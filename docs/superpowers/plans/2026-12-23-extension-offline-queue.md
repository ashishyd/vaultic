# Extension offline save queue: implementation plan

**Goal:** saves made while Vaultic is closed or locked wait encrypted in Chrome and are applied after unlock.
**Spec:** `docs/superpowers/specs/2026-12-23-extension-offline-queue-design.md`
**Constraints:** no new dependency, `crypto.ts` untouched, only the `alarms` permission added, no commit without the owner's OK.

## Task 1: app side
- Create `src/main/vault/save-queue.ts`: `generateQueueKey(): Promise<QueueKey>`, `decryptQueuedItem(item: unknown, key: QueueKey): QueuedSave | null`.
- Modify `src/main/vault/vault-store.ts`: `queueKey` field with backfill in both unlock paths; `queueKeyId`, `getQueuePublicKey()`, `decryptQueuedItems(items)`, `describeQueuedSaves(saves)`, `applyQueuedSaves(saves)`.
- Test `tests/save-queue.test.ts`: every row of the spec's table, two queued changes to one login, replay, damaged item, old vault without a key.

## Task 2: bridge
- `browser-bridge.ts`: `GET /v1/queue/key`, `POST /v1/queue`, `queueKeyId` in the login lookup reply.
- `vaultic-native-host.mjs` and `extension/bridge.js`: `queueKey` and `applyQueue`.

## Task 3: extension
- Create `extension/queue.js`: `saveOrQueue(type, payload)`, `noteQueueKey(result)`, `syncQueue(manual)`, `queueStatus()`, `discardQueue()`, `updateAlarm()`.
- `background.js`, `content.js`, `popup.html`, `popup.js`, `manifest.json`, `extension/README.md`.
- Test in the same file with a stubbed `chrome`: queue while offline, no plaintext in storage, sync, decline pauses, no key refuses, full queue refuses.

## Review focus
- Chrome kills the service worker while Touch ID is open: sync stays paused and a retry adds no duplicates.
- A save arrives while a sync is running: it must not be lost when the applied items are removed.
- Vaultic locks while Touch ID is open: items stay queued.
- An all-duplicate batch still needs Touch ID.
