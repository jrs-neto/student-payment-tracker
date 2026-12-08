import test from "node:test";
import assert from "node:assert/strict";
import { notifications, notificationDurations } from "../src/services/notifications.js";

test("notifications expose all semantic toast types with bounded durations", () => {
  assert.deepEqual(Object.keys(notifications), ["success", "error", "info", "warning"]);
  assert.deepEqual(notificationDurations, {
    success: 3500,
    info: 4500,
    warning: 5500,
    error: 6500,
  });
  assert.ok(Object.values(notificationDurations).every((duration) => duration > 0 && duration <= 7000));
});
