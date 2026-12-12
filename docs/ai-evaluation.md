# Local AI handover review packet

CareOps previously had deterministic workflow rules and a requirements catalog. The current optional model ranks relevant operational referral events, such as a request for information, booking changes, and sharing decisions. The request to the model contains fixed status and event codes with relative position numbers. The app renders accepted selections from authorised source rows using its English or Arabic event labels.

The review panel distinguishes **Latest recorded events** from **AI-suggested context**. It shows the latest retained events in each tracked group and opens the particular source for each item. Model output cannot modify clinical or operational state. Copying a draft requires the staff review checkbox. The feature is disabled by default. The normal referral and appointment screens remain available when the provider fails or times out.

## Reproduce the local evaluation

The observed run used Qwen2.5-1.5B-Instruct Q4_K_M GGUF from model revision [91cad51](https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/tree/91cad51170dc346986eccefdc2dd33a9da36ead9). The model file SHA-256 was `6a1a2eb6d15622bf3c96857206351ba97e1af16c30d7a74ee38970e434e9407e`. The llama.cpp server container digest was `sha256:fd349ea1bebb5b2eb1e31987260d955261d6c9f2d72bf7768d7922e76f0dcb1a`, using four CPU threads and a 4096-token context. Bind the server to loopback with the `careops-qwen` alias. Supply the local model settings to both commands and to the isolated demo if testing the UI.

```sh
export AI_HANDOVER_URL=http://127.0.0.1:8090/v1/chat/completions
export AI_HANDOVER_MODEL=careops-qwen
node scripts/evaluate-handover.mjs development
node scripts/evaluate-handover.mjs evaluation
node --test test/handover.test.js
```

## Observed model and boundary results

- Two development cases and seven separate evaluation cases use synthetic event arrays. The final raw model output missed a predeclared required event in all six evaluation cases with eligible records. It returned no picks in three of those six cases. The seventh case had no eligible evidence and skipped the model.
- All returned references resolved to provided source rows. No free-form claims are displayed. The local model supplied viable additional history on some cases, while its completeness was poor. After observing the initial evaluation, the app added recorded workflow, scheduling, consent, and delivery events alongside suggestions. The combined display contained all predeclared required events on the same seven cases. That result is a recheck of previously measured cases.
- Completed evaluation calls took 544–1,325 ms on the recorded run. Development calls included a 2,697 ms cold request. These timings describe this machine and model only.
- The HTTP fixture verified that wrong-facility staff, auditors, patients and signed-out users caused zero model calls. It confirmed that English and Arabic instruction-like free text stayed in the referral record and was excluded from the model payload. It exercised bad source references, arbitrary strings, duplicate selections, provider failure, record changes and session revocation during a request. Out-of-range responses fail closed. The model receives no text from patient-entered fields.
- Both language renderings use translated source labels for identical underlying events. The browser verified that links focus the cited event in English and Arabic. An independent fluent Arabic reviewer has yet to validate meaning, phrasing, and mixed-direction presentation.

[Development output](evidence/model-development.json) · [Evaluation output](evidence/model-evaluation.json) · [Draft preview](evidence/after/en-1440-journey-handover.jpg)

## Human review record

Give a reviewer the synthetic cases and the reference timeline. Have them classify each pick for source support, usefulness and missing context, and review the final ordered copy in both locales. Record whether a user can distinguish the suggestions from recorded events and can continue when the provider fails. Test successor cases that differ from the examples above before changing the approved model or deploying with operational data.

No human semantic acceptance or deployment approval has been recorded. The current model's omission rate supports keeping suggestions optional and subject to review.
