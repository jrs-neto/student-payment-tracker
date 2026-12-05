export function createInitialReceiptPageUiState() {
  return {
    linked: true,
    historyOpen: false,
    expandedHistoryGroups: new Set(),
  };
}

export function receiptPageUiReducer(state, action) {
  switch (action.type) {
    case "select-linked":
      return { ...state, linked: true };
    case "select-independent":
      return { ...state, linked: false };
    case "toggle-history":
      return { ...state, historyOpen: !state.historyOpen };
    case "toggle-history-group": {
      const expandedHistoryGroups = new Set(state.expandedHistoryGroups);
      if (expandedHistoryGroups.has(action.key)) expandedHistoryGroups.delete(action.key);
      else expandedHistoryGroups.add(action.key);
      return { ...state, expandedHistoryGroups };
    }
    default:
      return state;
  }
}
