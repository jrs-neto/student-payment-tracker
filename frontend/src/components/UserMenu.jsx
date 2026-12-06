import { useEffect, useRef, useState } from "react";
import { ChevronDown, LogOut, Settings, UserRound } from "lucide-react";
import { bindUserMenuDismissal, getHeaderDisplayName, getMenuFocusIndex } from "../services/userDisplay";
import UserAvatar from "./UserAvatar";

export default function UserMenu({ user, profile, demoMode, onNavigate, onLogout }) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const displayName = getHeaderDisplayName(profile?.professional_name, user?.name);

  useEffect(() => {
    if (!open) return undefined;
    const close = () => setOpen(false);
    return bindUserMenuDismissal(document, rootRef.current, close, triggerRef.current);
  }, [open]);

  useEffect(() => {
    if (open) rootRef.current?.querySelector('[role="menuitem"]')?.focus();
  }, [open]);

  const select = (action) => {
    setOpen(false);
    triggerRef.current?.focus();
    action();
  };

  function handleMenuKeyDown(event) {
    const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
    if (!keys.includes(event.key)) return;
    const items = Array.from(rootRef.current?.querySelectorAll('[role="menuitem"]') || []);
    if (items.length === 0) return;
    event.preventDefault();
    const currentIndex = items.indexOf(document.activeElement);
    const nextIndex = getMenuFocusIndex(event.key, currentIndex, items.length);
    items[nextIndex]?.focus();
  }

  return (
    <div className="relative" ref={rootRef}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Menu do usuário: ${displayName}`}
        onClick={() => setOpen((value) => !value)}
        className="flex max-w-[min(52vw,18rem)] items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-gray-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-purple-500 dark:hover:bg-[#38264F]"
      >
        <UserAvatar userId={user?.id} profile={profile} demoMode={demoMode} name={displayName} className="h-9 w-9 shrink-0" />
        <span className="min-w-0 truncate text-sm font-semibold text-gray-800 dark:text-gray-100">{displayName}</span>
        <ChevronDown size={16} aria-hidden="true" className="shrink-0 text-gray-500" />
      </button>

      {open && (
        <div role="menu" aria-label="Menu do usuário" onKeyDown={handleMenuKeyDown} onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }} className="absolute right-0 z-50 mt-2 w-52 overflow-hidden rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-1 shadow-xl">
          <button type="button" role="menuitem" onClick={() => select(() => onNavigate("perfil"))} className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-gray-100 focus:bg-gray-100 focus:outline-none dark:hover:bg-white/10 dark:focus:bg-white/10">
            <UserRound size={16} aria-hidden="true" />Meu perfil
          </button>
          <button type="button" role="menuitem" onClick={() => select(() => onNavigate("conta"))} className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-gray-100 focus:bg-gray-100 focus:outline-none dark:hover:bg-white/10 dark:focus:bg-white/10">
            <Settings size={16} aria-hidden="true" />Configurações
          </button>
          <button type="button" role="menuitem" onClick={() => select(onLogout)} className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm text-red-700 hover:bg-red-50 focus:bg-red-50 focus:outline-none dark:text-red-300 dark:hover:bg-red-950/40 dark:focus:bg-red-950/40">
            <LogOut size={16} aria-hidden="true" />Sair da conta
          </button>
        </div>
      )}
    </div>
  );
}
