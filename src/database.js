import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

export const services = ['cardiology', 'orthopedics', 'neurology', 'endocrinology', 'general']
export const roles = ['coordinator', 'reviewer', 'auditor', 'patient']

export function transaction(db, run) {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = run()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function openDatabase(path, mode) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')
  db.function('incident_location_key', { deterministic: true },
    location => location.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase())
  try {
    transaction(db, () => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS instance (mode TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS facilities (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, patient_system TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS facility_services (
          facility TEXT NOT NULL REFERENCES facilities(id), service TEXT NOT NULL,
          intake_open INTEGER NOT NULL CHECK(intake_open IN (0,1)),
          location_en TEXT NOT NULL, location_ar TEXT NOT NULL,
          description_en TEXT NOT NULL, description_ar TEXT NOT NULL,
          access_en TEXT NOT NULL, access_ar TEXT NOT NULL,
          version INTEGER NOT NULL CHECK(version>0), updated TEXT NOT NULL,
          PRIMARY KEY(facility,service)
        );
        CREATE TABLE IF NOT EXISTS directory_providers (
          id TEXT PRIMARY KEY, facility TEXT NOT NULL REFERENCES facilities(id), service TEXT NOT NULL,
          name_en TEXT NOT NULL, name_ar TEXT NOT NULL, role_en TEXT NOT NULL, role_ar TEXT NOT NULL,
          published INTEGER NOT NULL CHECK(published IN (0,1)),
          version INTEGER NOT NULL CHECK(version>0), updated TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS directory_providers_by_facility ON directory_providers(facility,service);
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY, issuer TEXT NOT NULL, subject TEXT NOT NULL,
          facility TEXT NOT NULL REFERENCES facilities(id), name TEXT NOT NULL,
          role TEXT NOT NULL CHECK(role IN ('coordinator','reviewer','auditor','patient')),
          patient_identifier TEXT, active INTEGER NOT NULL DEFAULT 1,
          UNIQUE(issuer,subject), UNIQUE(facility,patient_identifier),
          UNIQUE(id, facility)
        );
        CREATE TABLE IF NOT EXISTS referral_routing_rules (
          facility TEXT NOT NULL REFERENCES facilities(id), service TEXT NOT NULL, assignee TEXT,
          version INTEGER NOT NULL CHECK(version>0),
          PRIMARY KEY(facility,service),
          FOREIGN KEY(assignee,facility) REFERENCES users(id,facility)
        );
        CREATE TABLE IF NOT EXISTS sessions (
          digest TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
          expires INTEGER NOT NULL, last_seen INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS oidc_flows (
          digest TEXT PRIMARY KEY, state TEXT NOT NULL, verifier TEXT NOT NULL,
          nonce TEXT NOT NULL, expires INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS referrals (
          id TEXT PRIMARY KEY, facility TEXT NOT NULL REFERENCES facilities(id), patient TEXT NOT NULL,
          service TEXT NOT NULL CHECK(service IN ('cardiology','orthopedics','neurology','endocrinology','general')),
          reason TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('submitted','needs_info','approved')),
          request TEXT NOT NULL DEFAULT '', updated TEXT NOT NULL, created TEXT NOT NULL,
          version INTEGER NOT NULL DEFAULT 1,
          FOREIGN KEY(patient,facility) REFERENCES users(id,facility)
        );
        CREATE TABLE IF NOT EXISTS referral_submissions (
          referral TEXT PRIMARY KEY REFERENCES referrals(id), fingerprint TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS referral_clarifications (
          referral TEXT NOT NULL REFERENCES referrals(id), request_version INTEGER NOT NULL,
          request TEXT NOT NULL, response TEXT NOT NULL, responded TEXT NOT NULL,
          PRIMARY KEY(referral,request_version)
        );
        CREATE TABLE IF NOT EXISTS referral_service_corrections (
          referral TEXT NOT NULL REFERENCES referrals(id), version INTEGER NOT NULL,
          prior_service TEXT NOT NULL, service TEXT NOT NULL, rationale TEXT NOT NULL, corrected TEXT NOT NULL,
          PRIMARY KEY(referral,version)
        );
        CREATE TABLE IF NOT EXISTS referral_ownership (
          referral TEXT PRIMARY KEY REFERENCES referrals(id),
          assignee TEXT REFERENCES users(id),
          escalated INTEGER NOT NULL CHECK(escalated IN (0,1)),
          version INTEGER NOT NULL CHECK(version>0)
        );
        CREATE INDEX IF NOT EXISTS referral_received ON referrals(facility,status,created,id);
        CREATE INDEX IF NOT EXISTS referral_queue ON referrals(facility,updated DESC,id);
        CREATE INDEX IF NOT EXISTS patient_queue ON referrals(facility,patient,updated DESC,id);
        CREATE TABLE IF NOT EXISTS appointment_slots (
          id TEXT PRIMARY KEY, facility TEXT NOT NULL REFERENCES facilities(id), service TEXT NOT NULL,
          starts TEXT NOT NULL, is_open INTEGER NOT NULL DEFAULT 1 CHECK(is_open IN (0,1)),
          UNIQUE(facility,service,starts)
        );
        CREATE TABLE IF NOT EXISTS appointments (
          id TEXT PRIMARY KEY, slot TEXT NOT NULL REFERENCES appointment_slots(id),
          referral TEXT NOT NULL REFERENCES referrals(id), previous TEXT REFERENCES appointments(id),
          status TEXT NOT NULL CHECK(status IN ('scheduled','cancelled','rescheduled')),
          created TEXT NOT NULL
        );
        CREATE UNIQUE INDEX IF NOT EXISTS active_slot ON appointments(slot) WHERE status='scheduled';
        CREATE UNIQUE INDEX IF NOT EXISTS active_referral ON appointments(referral) WHERE status='scheduled';
        CREATE INDEX IF NOT EXISTS appointment_history ON appointments(referral,created DESC,id);
        CREATE TABLE IF NOT EXISTS appointment_waitlist (
          referral TEXT PRIMARY KEY REFERENCES referrals(id), joined TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS referral_messages (
          id TEXT PRIMARY KEY, referral TEXT NOT NULL REFERENCES referrals(id), author TEXT NOT NULL REFERENCES users(id),
          text TEXT NOT NULL, created TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS referral_message_order ON referral_messages(referral,created DESC,id DESC);
        CREATE TABLE IF NOT EXISTS referral_message_requests (
          message TEXT PRIMARY KEY REFERENCES referral_messages(id),
          request_version INTEGER NOT NULL CHECK(request_version>0)
        );
        CREATE TABLE IF NOT EXISTS referral_message_appointments (
          message TEXT PRIMARY KEY REFERENCES referral_messages(id),
          appointment TEXT NOT NULL REFERENCES appointments(id)
        );
        CREATE TABLE IF NOT EXISTS referral_sharing_consent (
          referral TEXT NOT NULL REFERENCES referrals(id), recipient TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('granted','withdrawn')),
          version INTEGER NOT NULL CHECK(version>0), changed TEXT NOT NULL,
          PRIMARY KEY(referral,recipient)
        );
        CREATE TABLE IF NOT EXISTS referral_deliveries (
          referral TEXT NOT NULL REFERENCES referrals(id), recipient TEXT NOT NULL,
          state TEXT NOT NULL CHECK(state IN ('sending','retryable','rejected','delivered')),
          attempts INTEGER NOT NULL CHECK(attempts>0), started INTEGER NOT NULL,
          updated TEXT NOT NULL, receipt TEXT, error TEXT,
          PRIMARY KEY(referral,recipient)
        );
        CREATE INDEX IF NOT EXISTS referral_delivery_queue ON referral_deliveries(recipient,updated DESC,referral);
        CREATE TABLE IF NOT EXISTS patient_inbox_reads (
          patient TEXT NOT NULL REFERENCES users(id), event TEXT NOT NULL, read_at TEXT NOT NULL,
          PRIMARY KEY(patient,event)
        );
        CREATE TABLE IF NOT EXISTS patient_inbox_preferences (
          patient TEXT PRIMARY KEY REFERENCES users(id),
          appointment_reminders INTEGER NOT NULL CHECK(appointment_reminders IN (0,1)),
          appointment_reminder_hours INTEGER NOT NULL DEFAULT 48 CHECK(appointment_reminder_hours IN (2,24,48))
        );
        CREATE TABLE IF NOT EXISTS complaints (
          id TEXT PRIMARY KEY, facility TEXT NOT NULL, patient TEXT NOT NULL,
          submitted_category TEXT NOT NULL, category TEXT NOT NULL, description TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('received','in_review','resolved')),
          resolution TEXT, created TEXT NOT NULL, updated TEXT NOT NULL,
          version INTEGER NOT NULL CHECK(version>0),
          FOREIGN KEY(patient,facility) REFERENCES users(id,facility)
        );
        CREATE INDEX IF NOT EXISTS facility_complaints ON complaints(facility,updated DESC,id);
        CREATE INDEX IF NOT EXISTS patient_complaints ON complaints(facility,patient,updated DESC,id);
        CREATE TABLE IF NOT EXISTS safety_incidents (
          id TEXT PRIMARY KEY, facility TEXT NOT NULL, reporter TEXT NOT NULL,
          description TEXT NOT NULL, location TEXT NOT NULL, event_date TEXT NOT NULL, category TEXT, impact TEXT,
          status TEXT NOT NULL CHECK(status IN ('reported','classified','closed')),
          follow_up TEXT, created TEXT NOT NULL, updated TEXT NOT NULL,
          version INTEGER NOT NULL CHECK(version>0),
          FOREIGN KEY(reporter,facility) REFERENCES users(id,facility)
        );
        CREATE INDEX IF NOT EXISTS facility_safety_incidents ON safety_incidents(facility,updated DESC,id);
        CREATE INDEX IF NOT EXISTS reporter_safety_incidents ON safety_incidents(facility,reporter,updated DESC,id);
        CREATE INDEX IF NOT EXISTS safety_incident_patterns ON safety_incidents(facility,event_date)
          WHERE category IS NOT NULL;
        CREATE TABLE IF NOT EXISTS corrective_actions (
          id TEXT PRIMARY KEY, incident TEXT NOT NULL REFERENCES safety_incidents(id),
          assignee TEXT NOT NULL REFERENCES users(id), description TEXT NOT NULL, due_date TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('open','submitted','verified')),
          evidence TEXT, review_note TEXT, updated TEXT NOT NULL,
          version INTEGER NOT NULL CHECK(version>0)
        );
        CREATE INDEX IF NOT EXISTS corrective_actions_incident ON corrective_actions(incident,due_date,id);
        CREATE INDEX IF NOT EXISTS corrective_actions_assignee ON corrective_actions(assignee,due_date,id);
        CREATE TABLE IF NOT EXISTS clinical_audit_samples (
          id TEXT PRIMARY KEY, facility TEXT NOT NULL, creator TEXT NOT NULL, date_from TEXT NOT NULL,
          date_through TEXT NOT NULL, requested_size INTEGER NOT NULL CHECK(requested_size BETWEEN 1 AND 25),
          population INTEGER NOT NULL CHECK(population>0), created TEXT NOT NULL,
          FOREIGN KEY(creator,facility) REFERENCES users(id,facility)
        );
        CREATE INDEX IF NOT EXISTS clinical_audit_samples_facility ON clinical_audit_samples(facility,created DESC,id);
        CREATE TABLE IF NOT EXISTS clinical_audit_sample_items (
          sample TEXT NOT NULL REFERENCES clinical_audit_samples(id), incident TEXT NOT NULL REFERENCES safety_incidents(id),
          position INTEGER NOT NULL, finding TEXT CHECK(finding IN ('met','follow_up')), notes TEXT,
          version INTEGER NOT NULL DEFAULT 0 CHECK(version>=0),
          PRIMARY KEY(sample,incident), UNIQUE(sample,position)
        );
        CREATE TABLE IF NOT EXISTS audit (
          id INTEGER PRIMARY KEY, facility TEXT NOT NULL REFERENCES facilities(id),
          actor TEXT NOT NULL, action TEXT NOT NULL, referral TEXT, occurred TEXT NOT NULL, service TEXT, complaint TEXT,
          incident TEXT, corrective_action TEXT, audit_sample TEXT, directory_provider TEXT
        );
        CREATE INDEX IF NOT EXISTS referral_activity ON audit(referral,occurred DESC);
        CREATE INDEX IF NOT EXISTS facility_audit ON audit(facility,id DESC);
        CREATE INDEX IF NOT EXISTS facility_audit_action ON audit(facility,action);
        CREATE INDEX IF NOT EXISTS facility_audit_date ON audit(facility,occurred);
        CREATE TABLE IF NOT EXISTS appointment_audit_events (
          audit_event INTEGER PRIMARY KEY REFERENCES audit(id),
          appointment TEXT NOT NULL REFERENCES appointments(id)
        );
        CREATE TRIGGER IF NOT EXISTS audit_no_update BEFORE UPDATE ON audit
        BEGIN SELECT RAISE(ABORT,'Audit records are append-only'); END;
        CREATE TRIGGER IF NOT EXISTS audit_no_delete BEFORE DELETE ON audit
        BEGIN SELECT RAISE(ABORT,'Audit records are append-only'); END;
      `)
      const auditColumns = db.prepare('PRAGMA table_info(audit)').all().map(column => column.name)
      if (!auditColumns.includes('service')) db.exec('ALTER TABLE audit ADD COLUMN service TEXT')
      if (!auditColumns.includes('complaint')) db.exec('ALTER TABLE audit ADD COLUMN complaint TEXT')
      if (!auditColumns.includes('incident')) db.exec('ALTER TABLE audit ADD COLUMN incident TEXT')
      if (!auditColumns.includes('corrective_action')) db.exec('ALTER TABLE audit ADD COLUMN corrective_action TEXT')
      if (!auditColumns.includes('audit_sample')) db.exec('ALTER TABLE audit ADD COLUMN audit_sample TEXT')
      if (!auditColumns.includes('directory_provider')) db.exec('ALTER TABLE audit ADD COLUMN directory_provider TEXT')
      const messageContextColumns = db.prepare('PRAGMA table_info(referral_message_appointments)').all()
      if (!messageContextColumns.some(column => column.name === 'audit_event')) {
        db.exec('ALTER TABLE referral_message_appointments ADD COLUMN audit_event INTEGER REFERENCES audit(id)')
      }
      if (!messageContextColumns.some(column => column.name === 'reply_to_question')) {
        db.exec('ALTER TABLE referral_message_appointments ADD COLUMN reply_to_question TEXT REFERENCES referral_messages(id)')
      }
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS appointment_message_audit ON referral_message_appointments(audit_event)')
      const complaintColumns = db.prepare('PRAGMA table_info(complaints)').all().map(column => column.name)
      if (!complaintColumns.includes('channel')) db.exec("ALTER TABLE complaints ADD COLUMN channel TEXT NOT NULL DEFAULT 'portal'")
      if (!complaintColumns.includes('language')) db.exec("ALTER TABLE complaints ADD COLUMN language TEXT NOT NULL DEFAULT 'unknown'")
      if (!complaintColumns.includes('intake_actor')) db.exec('ALTER TABLE complaints ADD COLUMN intake_actor TEXT REFERENCES users(id)')
      db.exec('CREATE INDEX IF NOT EXISTS facility_complaint_intake ON complaints(facility,created)')
      const inboxPreferenceColumns = db.prepare('PRAGMA table_info(patient_inbox_preferences)').all()
      if (!inboxPreferenceColumns.some(column => column.name === 'appointment_reminder_hours')) {
        db.exec(`ALTER TABLE patient_inbox_preferences ADD COLUMN appointment_reminder_hours
          INTEGER NOT NULL DEFAULT 48 CHECK(appointment_reminder_hours IN (2,24,48))`)
      }
      const instance = db.prepare('SELECT mode FROM instance').get()
      if (instance && instance.mode !== mode) throw new Error('Database was initialized for a different application mode')
      if (!instance) db.prepare('INSERT INTO instance VALUES (?)').run(mode)
    })
  } catch (error) {
    db.close()
    throw error
  }
  return db
}

export function audit(db, user, action, referral = null, service = null, complaint = null, incident = null, correctiveAction = null, auditSample = null, directoryProvider = null) {
  return db.prepare(`INSERT INTO audit(facility,actor,action,referral,occurred,service,complaint,incident,corrective_action,audit_sample,directory_provider)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
    .run(user.facility, user.id, action, referral, new Date().toISOString(), service, complaint, incident, correctiveAction, auditSample, directoryProvider).lastInsertRowid
}

export function seedDemo(db) {
  transaction(db, () => {
    for (const [id, name] of [['meridian', 'Meridian Medical Center'], ['harbor', 'Harbor Specialty Clinic']]) {
      if (!db.prepare('SELECT id FROM facilities WHERE id=?').get(id)) {
        db.prepare('INSERT INTO facilities VALUES(?,?,?)').run(id, name, `https://demo.invalid/${id}/patient-id`)
        const profiles = [
          ['reviewer', 'Dana Morgan'], ['coordinator', 'Noor Haddad'],
          ['auditor', 'Avery Brooks'], ['patient', 'Sam Lee']
        ]
        for (const [role, name] of profiles) {
          db.prepare('INSERT INTO users(id,issuer,subject,facility,name,role,patient_identifier) VALUES(?,?,?,?,?,?,?)')
            .run(`${id}-${role}`, 'demo', `${id}-${role}`, id, name, role, role === 'patient' ? `DEMO-${id}` : null)
        }

        const count = id === 'meridian' ? 32 : 10
        const sampleEvents = []
        for (let i = 0; i < count; i++) {
          const status = i % 7 < 3 ? 'submitted' : i % 7 < 5 ? 'needs_info' : 'approved'
          const created = new Date(Date.now() - (Math.floor(i / 3) * 86400000 + (i % 3 + 1) * 3600000)).toISOString()
          const service = services[i % services.length]
          const referral = randomUUID()
          db.prepare('INSERT INTO referrals(id,facility,patient,service,reason,status,request,updated,created) VALUES(?,?,?,?,?,?,?,?,?)')
            .run(referral, id, `${id}-patient`, service, 'Synthetic referral for a specialty appointment.',
              status, status === 'needs_info' ? 'Please confirm the referring clinic and preferred time of day.' : '', created, created)
          if (status !== 'submitted') {
            sampleEvents.push([id, `${id}-reviewer`, status === 'approved' ? 'referral_approved' : 'information_requested', referral, created])
          }
        }
        const addEvent = db.prepare('INSERT INTO audit(facility,actor,action,referral,occurred) VALUES(?,?,?,?,?)')
        for (const event of sampleEvents.reverse()) addEvent.run(...event)
      }
      const directory = [
        ['cardiology', 'Heart and circulation referrals.', 'إحالات أمراض القلب والدورة الدموية.'],
        ['orthopedics', 'Referrals for bone, joint, and movement concerns.', 'إحالات مشاكل العظام والمفاصل والحركة.'],
        ['neurology', 'Referrals for concerns involving the nervous system.', 'إحالات مشاكل الجهاز العصبي.'],
        ['endocrinology', 'Referrals for concerns involving hormones and metabolism.', 'إحالات مشاكل الهرمونات والتمثيل الغذائي.'],
        ['general', 'General medicine referrals and follow-up.', 'إحالات الطب العام والمتابعة.']
      ]
      const addProfile = db.prepare(`INSERT OR IGNORE INTO facility_services
        VALUES(?,?,1,?,?,?,?,?,?,1,?)`)
      for (const [service, descriptionEn, descriptionAr] of directory) {
        addProfile.run(id, service, 'Outpatient reception', 'استقبال العيادات الخارجية', descriptionEn, descriptionAr,
          'Ask the reception desk about step-free access or assistance.', 'اسأل موظفي الاستقبال عن سهولة الوصول أو المساعدة.',
          new Date().toISOString())
      }
      const day = new Date()
      day.setUTCHours(8, 0, 0, 0)
      const addSlot = db.prepare('INSERT OR IGNORE INTO appointment_slots(id,facility,service,starts) VALUES(?,?,?,?)')
      for (const service of services) {
        for (let offset = 1; offset <= 5; offset++) {
          const starts = new Date(day.valueOf() + offset * 86400000).toISOString()
          addSlot.run(randomUUID(), id, service, starts)
        }
      }
    }
  })
}
