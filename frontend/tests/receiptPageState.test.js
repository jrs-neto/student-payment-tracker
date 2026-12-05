import assert from "node:assert/strict";
import test from "node:test";

import { createInitialReceiptPageUiState, receiptPageUiReducer } from "../src/services/receiptPageState.js";

test("linked receipt is selected by default and receipt type can switch both ways", () => {
  let state = createInitialReceiptPageUiState();
  assert.equal(state.linked, true);
  state = receiptPageUiReducer(state, { type: "select-independent" });
  assert.equal(state.linked, false);
  state = receiptPageUiReducer(state, { type: "select-linked" });
  assert.equal(state.linked, true);
});

test("history and each month disclosure start closed and toggle independently", () => {
  let state = createInitialReceiptPageUiState();
  assert.equal(state.historyOpen, false);
  assert.equal(state.expandedHistoryGroups.size, 0);
  state = receiptPageUiReducer(state, { type: "toggle-history" });
  assert.equal(state.historyOpen, true);
  assert.equal(state.expandedHistoryGroups.size, 0);
  state = receiptPageUiReducer(state, { type: "toggle-history-group", key: "2026-04" });
  state = receiptPageUiReducer(state, { type: "toggle-history-group", key: "2026-03" });
  assert.deepEqual([...state.expandedHistoryGroups], ["2026-04", "2026-03"]);
  state = receiptPageUiReducer(state, { type: "toggle-history-group", key: "2026-04" });
  assert.deepEqual([...state.expandedHistoryGroups], ["2026-03"]);
});
