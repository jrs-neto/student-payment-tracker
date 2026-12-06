import { useEffect, useState } from "react";
import api from "../services/api";
import { getDemoApi } from "../services/demoDataApi";
import { getUserInitials } from "../services/userDisplay";

export default function UserAvatar({ userId, profile, demoMode = false, name = "", className = "" }) {
  const [source, setSource] = useState("");

  useEffect(() => {
    let active = true;
    let objectUrl = "";
    setSource("");
    if (!userId || !profile?.has_avatar) return undefined;

    const dataApi = demoMode ? getDemoApi(api) : api;
    dataApi.get("/profile/avatar", { responseType: "blob" })
      .then((response) => {
        if (!active || !(response.data instanceof Blob)) return;
        objectUrl = URL.createObjectURL(response.data);
        setSource(objectUrl);
      })
      .catch(() => {
        if (active) setSource("");
      });

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [userId, profile?.has_avatar, profile?.avatar_updated_at, demoMode]);

  return (
    <span className={`inline-flex items-center justify-center overflow-hidden rounded-full bg-purple-100 font-semibold text-purple-800 dark:bg-purple-900/60 dark:text-purple-200 ${className}`}>
      {source ? <img src={source} alt="" className="h-full w-full object-cover" onError={() => setSource("")} /> : <span aria-hidden="true">{getUserInitials(name)}</span>}
    </span>
  );
}
