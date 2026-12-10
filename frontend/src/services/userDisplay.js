export function getHeaderDisplayName(professionalName, accountName) {
  const source =
    typeof professionalName === "string" && professionalName.trim()
      ? professionalName
      : typeof accountName === "string"
        ? accountName
        : "";
  const parts = source.trim().split(/\s+/).filter(Boolean);
  if (parts.length < 2) return parts[0] || "Minha conta";
  return `${parts[0]} ${parts.at(-1)}`;
}

export function getUserInitials(name) {
  const parts = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "?";
  return `${parts[0][0]}${parts.length > 1 ? parts.at(-1)[0] : ""}`.toLocaleUpperCase("pt-BR");
}

export function shouldDismissUserMenu(event, menuElement) {
  if (event?.type === "keydown") return event.key === "Escape";
  return event?.type === "pointerdown" && Boolean(menuElement) && !menuElement.contains(event.target);
}

export function getMenuFocusIndex(key, currentIndex, itemCount) {
  if (itemCount < 1) return -1;
  if (key === "Home") return 0;
  if (key === "End") return itemCount - 1;
  if (currentIndex < 0) return key === "ArrowUp" ? itemCount - 1 : 0;
  if (key === "ArrowDown") return (currentIndex + 1 + itemCount) % itemCount;
  if (key === "ArrowUp") return (currentIndex - 1 + itemCount) % itemCount;
  return currentIndex;
}

export function mergeIssuerProfileValues(current, profile, accountName, editedFields) {
  const defaults = {
    issuer_name: profile?.professional_name || accountName || "",
    issuer_institution_name: profile?.institution_name || "",
    issuer_document: profile?.tax_document || "",
    issuer_phone: profile?.phone || "",
    city: profile?.city || "",
  };
  const next = { ...current };
  for (const [field, value] of Object.entries(defaults)) {
    if (!editedFields.has(field)) next[field] = value;
  }
  return next;
}

export function bindUserMenuDismissal(documentTarget, menuElement, onDismiss, triggerElement) {
  const handleEvent = (event) => {
    if (!shouldDismissUserMenu(event, menuElement)) return;
    onDismiss();
    if (event.type === "keydown") triggerElement?.focus();
  };
  documentTarget.addEventListener("pointerdown", handleEvent);
  documentTarget.addEventListener("keydown", handleEvent);
  return () => {
    documentTarget.removeEventListener("pointerdown", handleEvent);
    documentTarget.removeEventListener("keydown", handleEvent);
  };
}
