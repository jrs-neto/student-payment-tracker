import { useEffect, useMemo, useState } from "react";
import { Camera, ImagePlus, LoaderCircle, Trash2, UserRound } from "lucide-react";
import api, { getApiErrorMessage } from "../services/api";
import { getDemoApi } from "../services/demoDataApi";
import UserAvatar from "../components/UserAvatar";
import { getProfileValidationError } from "../services/profileValidation";
import { notifications } from "../services/notifications";

const EMPTY_PROFILE = {
  professional_name: "",
  tax_document: "",
  phone: "",
  city: "",
  institution_name: "",
  has_avatar: false,
};
const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const ALLOWED_IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export default function UserProfilePage({ user, profile, profileLoading, profileError, demoMode, onProfileUpdated, onRetry }) {
  const dataApi = useMemo(() => (demoMode ? getDemoApi(api) : api), [demoMode]);
  const [form, setForm] = useState(EMPTY_PROFILE);
  const [selectedPhoto, setSelectedPhoto] = useState(null);
  const [previewUrl, setPreviewUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!profile) return;
    setForm({
      professional_name: profile.professional_name || "",
      tax_document: profile.tax_document || "",
      phone: profile.phone || "",
      city: profile.city || "",
      institution_name: profile.institution_name || "",
    });
  }, [profile]);

  useEffect(() => () => {
    if (previewUrl) URL.revokeObjectURL(previewUrl);
  }, [previewUrl]);

  function updateField(event) {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
    setError("");
  }

  async function saveProfile(event) {
    event.preventDefault();
    setError("");
    const validationError = getProfileValidationError(form);
    if (validationError) {
      setError(validationError);
      return;
    }

    setSaving(true);
    try {
      const response = await dataApi.patch("/profile", {
        professional_name: form.professional_name.trim() || null,
        tax_document: form.tax_document.trim() || null,
        phone: form.phone.trim() || null,
        city: form.city.trim() || null,
        institution_name: form.institution_name.trim() || null,
      });
      onProfileUpdated(response.data);
      notifications.success("Perfil atualizado.");
    } catch (requestError) {
      setError(await getApiErrorMessage(requestError));
    } finally {
      setSaving(false);
    }
  }

  function selectPhoto(event) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setError("");

    if (previewUrl) URL.revokeObjectURL(previewUrl);

    if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
      setError("Escolha uma imagem JPEG, PNG ou WebP.");
      return;
    }
    if (file.size > MAX_AVATAR_BYTES) {
      setError("A foto deve ter no máximo 2 MB.");
      return;
    }
    setSelectedPhoto(file);
    setPreviewUrl(URL.createObjectURL(file));
  }

  async function savePhoto() {
    if (!selectedPhoto) return;
    setError("");
    setPhotoBusy(true);
    try {
      const response = await dataApi.put("/profile/avatar", selectedPhoto, {
        headers: { "Content-Type": selectedPhoto.type },
      });
      onProfileUpdated(response.data);
      setSelectedPhoto(null);
      setPreviewUrl("");
      notifications.success("Foto de perfil atualizada.");
    } catch (requestError) {
      setError(await getApiErrorMessage(requestError));
    } finally {
      setPhotoBusy(false);
    }
  }

  async function removePhoto() {
    if (selectedPhoto) {
      setSelectedPhoto(null);
      setPreviewUrl("");
      return;
    }
    if (!profile?.has_avatar) return;
    setError("");
    setPhotoBusy(true);
    try {
      await dataApi.delete("/profile/avatar");
      onProfileUpdated({ ...profile, has_avatar: false, avatar_url: null, avatar_updated_at: null });
      notifications.success("Foto de perfil removida.");
    } catch (requestError) {
      setError(await getApiErrorMessage(requestError));
    } finally {
      setPhotoBusy(false);
    }
  }

  if (profileLoading) {
    return <div className="flex min-h-64 items-center justify-center gap-2 text-sm text-gray-500"><LoaderCircle className="animate-spin" size={18} />Carregando perfil...</div>;
  }

  if (!profile && profileError) {
    return <section className="mx-auto max-w-3xl px-4 py-10"><div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-5 text-sm text-red-800">{profileError}<button type="button" onClick={onRetry} className="ml-3 font-semibold underline">Tentar novamente</button></div></section>;
  }

  const shownProfile = profile || EMPTY_PROFILE;
  const inputClass = "mt-1 w-full rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 py-2.5 text-sm text-[var(--text-main)] outline-none focus:border-purple-500 focus:ring-2 focus:ring-purple-500/20";

  return (
    <section className="mx-auto max-w-3xl px-4 py-8 sm:px-6">
      <header className="mb-6">
        <p className="text-sm font-medium text-purple-700 dark:text-[#A78BFA]">Minha conta</p>
        <h1 className="mt-1 text-2xl font-bold text-[var(--text-main)]">Meu perfil</h1>
        <p className="mt-2 text-sm text-[var(--text-muted)]">Seus dados profissionais podem ser alterados antes de emitir cada recibo.</p>
      </header>

      {demoMode && <p role="status" className="mb-5 rounded-lg bg-purple-50 p-3 text-sm text-purple-900 dark:bg-purple-950/40 dark:text-purple-200">Perfil demonstrativo: as alterações ficam somente nesta sessão.</p>}

      <div className="mb-6 flex flex-col gap-5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-5 sm:flex-row sm:items-center">
        <div className="flex items-center gap-4">
          <UserAvatar userId={user?.id} profile={selectedPhoto ? { has_avatar: false } : shownProfile} demoMode={demoMode} name={form.professional_name || user?.name} className="h-20 w-20 text-xl" />
          {previewUrl && <img src={previewUrl} alt="Prévia da nova foto de perfil" className="h-20 w-20 rounded-full object-cover" />}
        </div>
        <div className="flex flex-wrap gap-2">
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-[var(--border-color)] px-3 py-2 text-sm font-medium hover:bg-gray-50 dark:hover:bg-white/5">
            <ImagePlus size={16} />Escolher foto
            <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" aria-label="Escolher foto de perfil" onChange={selectPhoto} />
          </label>
          {selectedPhoto && <button type="button" onClick={savePhoto} disabled={photoBusy} className="inline-flex items-center gap-2 rounded-lg bg-purple-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60">{photoBusy ? <LoaderCircle size={16} className="animate-spin" /> : <Camera size={16} />}Salvar foto</button>}
          {(selectedPhoto || shownProfile.has_avatar) && <button type="button" onClick={removePhoto} disabled={photoBusy} className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 dark:text-red-300 dark:hover:bg-red-950/30"><Trash2 size={16} />Remover foto</button>}
        </div>
        <p className="text-xs text-[var(--text-muted)]">JPEG, PNG ou WebP; até 2 MB. A imagem é usada apenas na interface.</p>
      </div>

      <form onSubmit={saveProfile} className="space-y-5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-5">
        <div className="mb-1 flex items-center gap-2 text-[var(--text-main)]"><UserRound size={18} className="text-purple-600" /><h2 className="font-semibold">Dados profissionais</h2></div>
        <label className="block text-sm font-medium text-[var(--text-main)]">Nome completo{` `}<input className={inputClass} name="professional_name" value={form.professional_name} onChange={updateField} maxLength={150} autoComplete="name" /></label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="block text-sm font-medium text-[var(--text-main)]">CPF ou CNPJ (opcional)<input className={inputClass} name="tax_document" value={form.tax_document} onChange={updateField} maxLength={18} autoComplete="off" /></label>
          <label className="block text-sm font-medium text-[var(--text-main)]">Telefone (opcional)<input className={inputClass} name="phone" value={form.phone} onChange={updateField} maxLength={32} autoComplete="tel" /></label>
        </div>
        <label className="block text-sm font-medium text-[var(--text-main)]">Cidade (opcional)<input className={inputClass} name="city" value={form.city} onChange={updateField} maxLength={150} autoComplete="address-level2" /></label>
        <label className="block text-sm font-medium text-[var(--text-main)]">Nome da escola ou instituição (opcional)<input className={inputClass} name="institution_name" value={form.institution_name} onChange={updateField} maxLength={150} autoComplete="organization" /></label>

        {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">{error}</p>}
        <button type="submit" disabled={saving} className="inline-flex items-center gap-2 rounded-lg bg-purple-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-60">{saving && <LoaderCircle size={16} className="animate-spin" />}Salvar perfil</button>
      </form>
    </section>
  );
}
