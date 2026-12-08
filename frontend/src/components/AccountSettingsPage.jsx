
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Link2,
  LoaderCircle,
  Mail,
  Plus,
  ShieldCheck,
  Trash2,
  UserRound,
  Unplug,
} from "lucide-react";

import GoogleSignInButton from "./GoogleSignInButton";
import { authService } from "../services/authService";
import { gmailConnectionService } from "../services/gmailConnectionService";
import { reminderSettingsService } from "../services/reminderSettingsService";
import { getApiErrorMessage } from "../services/apiError";

export default function AccountSettingsPage({
  user,
  isDemo,
  onGoogleLinked,
  gmailCallbackStatus,
  onGmailCallbackHandled,
}) {
  const [password, setPassword] = useState("");
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  const [gmailConnection, setGmailConnection] = useState(null);
  const [loadingGmail, setLoadingGmail] = useState(true);
  const [connectingGmail, setConnectingGmail] = useState(false);
  const [disconnectingGmail, setDisconnectingGmail] = useState(false);
  const [gmailError, setGmailError] = useState("");
  const [gmailSuccess, setGmailSuccess] = useState("");

  const [reminderDays, setReminderDays] = useState(["7", "1"]);
  const [loadingReminderSettings, setLoadingReminderSettings] = useState(true);
  const [savingReminderSettings, setSavingReminderSettings] = useState(false);
  const [reminderError, setReminderError] = useState("");
  const [reminderSuccess, setReminderSuccess] = useState("");

  const passwordRef = useRef("");
  const linkingRef = useRef(false);
  const callbackHandledRef = useRef(false);

  const hasGoogleStatus = typeof user?.googleLinked === "boolean";
  const googleLinked = user?.googleLinked === true;
  const demoAccount = isDemo || user?.isDemo === true || user?.is_demo === true;

  const loadGmailConnection = useCallback(async () => {
    try {
      setLoadingGmail(true);
      setGmailError("");

      const connection = await gmailConnectionService.getConnection();
      setGmailConnection(connection);

      return { connection, error: null };
    } catch (requestError) {
      const message = await getApiErrorMessage(requestError);
      setGmailError(message);

      return { connection: null, error: message };
    } finally {
      setLoadingGmail(false);
    }
  }, []);

  useEffect(() => {
    if (demoAccount) {
      setLoadingGmail(false);
      return;
    }

    // Evita uma segunda consulta quando o status OAuth é consumido.
    if (callbackHandledRef.current && !gmailCallbackStatus) {
      return;
    }

    let isMounted = true;

    async function loadConnection() {
      const result = await loadGmailConnection();

      if (!isMounted) return;

      if (gmailCallbackStatus === "success") {
        if (result.connection?.connected) {
          setGmailSuccess("Conta Gmail conectada com sucesso!");
          setGmailError("");
        } else {
          setGmailSuccess("");

          if (!result.error) {
            setGmailError(
              "O Gmail não confirmou a conexão. Consulte o status e tente novamente."
            );
          }
        }
      } else if (gmailCallbackStatus === "failed") {
        setGmailError(
          "A autorização do Gmail não foi concluída. Você pode tentar novamente."
        );
      } else if (gmailCallbackStatus === "error") {
        setGmailError(
          "Ocorreu um erro ao conectar o Gmail. Tente novamente."
        );
      }

      if (gmailCallbackStatus) {
        callbackHandledRef.current = true;
        onGmailCallbackHandled?.();
      }
    }

    loadConnection();

    return () => {
      isMounted = false;
    };
  }, [
    demoAccount,
    gmailCallbackStatus,
    loadGmailConnection,
    onGmailCallbackHandled,
  ]);


  useEffect(() => {
    let isMounted = true;

    async function loadReminderSettings() {
      try {
        setLoadingReminderSettings(true);
        setReminderError("");

        const settings = await reminderSettingsService.getSettings();

        if (!isMounted) return;

        if (
          Array.isArray(settings?.reminder_days) &&
          settings.reminder_days.length > 0
        ) {
          setReminderDays(settings.reminder_days.map(String));
        }
      } catch (requestError) {
        const message = await getApiErrorMessage(requestError);

        if (isMounted) {
          setReminderError(message);
        }
      } finally {
        if (isMounted) {
          setLoadingReminderSettings(false);
        }
      }
    }

    loadReminderSettings();

    return () => {
      isMounted = false;
    };
  }, []);


  const clearPassword = useCallback(() => {
    passwordRef.current = "";
    setPassword("");
  }, []);

  const handleGoogleCredential = useCallback(async (idToken) => {
    if (linkingRef.current) return;

    setError("");
    setSuccess("");

    const currentPassword = passwordRef.current;

    if (!currentPassword) {
      setError("Informe sua senha atual antes de continuar com Google.");
      return;
    }

    linkingRef.current = true;

    try {
      setLinking(true);

      const result = await authService.linkGoogle(currentPassword, idToken);

      clearPassword();
      onGoogleLinked?.(result.user);
      setSuccess(result.message || "Conta Google vinculada com sucesso.");
    } catch (requestError) {
      clearPassword();
      setError(await getApiErrorMessage(requestError));
    } finally {
      linkingRef.current = false;
      setLinking(false);
    }
  }, [clearPassword, onGoogleLinked]);

  const handleGoogleError = useCallback((message) => {
    passwordRef.current = "";
    setPassword("");
    setError(message || "Não foi possível iniciar a autenticação Google.");
    setSuccess("");
  }, []);

  function handlePasswordChange(event) {
    passwordRef.current = event.target.value;
    setPassword(event.target.value);
    setError("");
    setSuccess("");
  }

  async function handleConnectGmail() {
    try {
      setConnectingGmail(true);
      setGmailError("");
      setGmailSuccess("");

      const authorizationUrl =
        await gmailConnectionService.startAuthorization();

      window.location.assign(authorizationUrl);
    } catch (requestError) {
      setGmailError(await getApiErrorMessage(requestError));
      setConnectingGmail(false);
    }
  }

  async function handleDisconnectGmail() {
    const confirmed = window.confirm(
      "Deseja realmente desconectar esta conta Gmail? Os recibos e lembretes deixarão de ser enviados até que outra conta seja conectada."
    );

    if (!confirmed) return;

    try {
      setDisconnectingGmail(true);
      setGmailError("");
      setGmailSuccess("");

      await gmailConnectionService.disconnect();

      setGmailConnection({
        connected: false,
        gmail_email: null,
        created_at: null,
      });

      setGmailSuccess("Conta Gmail desconectada com sucesso.");
    } catch (requestError) {
      setGmailError(await getApiErrorMessage(requestError));
    } finally {
      setDisconnectingGmail(false);
    }
  }

  function handleReminderDayChange(index, value) {
    setReminderDays((current) =>
      current.map((day, currentIndex) =>
        currentIndex === index ? value : day
      )
    );

    setReminderError("");
    setReminderSuccess("");
  }

  function handleAddReminderDay() {
    if (reminderDays.length >= 3) return;

    setReminderDays((current) => [...current, ""]);
    setReminderError("");
    setReminderSuccess("");
  }

  function handleRemoveReminderDay(index) {
    if (reminderDays.length <= 1) return;

    setReminderDays((current) =>
      current.filter((_, currentIndex) => currentIndex !== index)
    );

    setReminderError("");
    setReminderSuccess("");
  }

  async function handleSaveReminderSettings(event) {
    event.preventDefault();

    setReminderError("");
    setReminderSuccess("");

    const days = reminderDays.map((day) => Number(day));

    if (
      days.some(
        (day) =>
          !Number.isInteger(day) ||
          day < 1 ||
          day > 90
      )
    ) {
      setReminderError(
        "Informe um prazo válido entre 1 e 90 dias para cada lembrete."
      );
      return;
    }

    if (new Set(days).size !== days.length) {
      setReminderError("Não é possível cadastrar prazos repetidos.");
      return;
    }

    try {
      setSavingReminderSettings(true);

      const settings =
        await reminderSettingsService.updateSettings(days);

      if (Array.isArray(settings?.reminder_days)) {
        setReminderDays(settings.reminder_days.map(String));
      } else {
        setReminderDays(days.map(String));
      }

      setReminderSuccess("Prazos de lembrete salvos com sucesso.");
    } catch (requestError) {
      setReminderError(await getApiErrorMessage(requestError));
    } finally {
      setSavingReminderSettings(false);
    }
  }

  return (
    <section className="max-w-4xl mx-auto px-4 py-8 sm:px-6">
      <header className="mb-6">
        <p className="text-sm font-medium text-purple-700 dark:text-[#A78BFA]">
          Configurações
        </p>
        <h1 className="mt-1 text-2xl font-bold text-gray-900 dark:text-gray-100">
          Sua conta
        </h1>
        <p className="mt-2 text-sm text-gray-600 dark:text-gray-400">
          Consulte seus dados e gerencie o acesso à sua conta.
        </p>
      </header>

      <div className="grid gap-5 lg:grid-cols-[0.9fr_1.1fr]">
        <section className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-5 shadow-sm">
          <div className="mb-4 flex items-center gap-2 text-gray-900 dark:text-gray-100">
            <UserRound size={19} className="text-purple-600 dark:text-[#A78BFA]" />
            <h2 className="font-semibold">Informações da conta</h2>
          </div>

          <dl className="space-y-4 text-sm">
            <div>
              <dt className="text-gray-500 dark:text-gray-400">Nome</dt>
              <dd className="mt-1 font-medium text-gray-900 dark:text-gray-100">
                {user?.name || "—"}
              </dd>
            </div>

            <div>
              <dt className="text-gray-500 dark:text-gray-400">Tipo de conta</dt>
              <dd className="mt-1 font-medium text-gray-900 dark:text-gray-100">
                {demoAccount ? "Demonstração" : "Conta pessoal"}
              </dd>
            </div>
          </dl>
        </section>

        <section className="rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-5 shadow-sm">
          <div className="mb-4 flex items-center gap-2 text-gray-900 dark:text-gray-100">
            <Link2 size={19} className="text-purple-600 dark:text-[#A78BFA]" />
            <h2 className="font-semibold">Acesso com Google</h2>
          </div>

          {googleLinked ? (
            <div className="rounded-lg border border-green-200 bg-green-50 p-4 text-green-800 dark:border-green-900 dark:bg-green-950/40 dark:text-green-300">
              <div className="flex items-center gap-2 font-semibold">
                <CheckCircle2 size={19} />
                <span>Conta Google vinculada</span>
              </div>
              <p className="mt-2 text-sm">
                Você pode entrar com sua senha ou com esta conta Google. A identidade vinculada não pode ser substituída aqui.
              </p>
            </div>
          ) : demoAccount ? (
            <div className="rounded-lg border border-purple-200 bg-purple-50 p-4 text-sm text-purple-900 dark:border-purple-900 dark:bg-purple-950/40 dark:text-purple-200">
              <div className="flex items-center gap-2 font-semibold">
                <ShieldCheck size={18} />
                <span>Vinculação indisponível</span>
              </div>
              <p className="mt-2">
                Contas de demonstração não podem vincular uma identidade Google.
              </p>
            </div>
          ) : (
            <>
              {hasGoogleStatus ? (
                <p className="mb-4 text-sm text-gray-600 dark:text-gray-400">
                  Esta conta ainda não está vinculada ao Google.
                </p>
              ) : (
                <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
                  Não foi possível confirmar o vínculo nesta sessão. Você pode confirmar ou vincular usando a senha da conta e a identidade Google correta.
                </p>
              )}

              <label
                htmlFor="account-link-password"
                className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
              >
                Senha atual
              </label>

              <div className="relative mb-4">
                <KeyRound size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
                <input
                  id="account-link-password"
                  type="password"
                  value={password}
                  onChange={handlePasswordChange}
                  autoComplete="current-password"
                  disabled={linking}
                  className="w-full rounded-lg border border-gray-300 bg-white py-2.5 pl-10 pr-3 text-sm text-gray-900 outline-none transition focus:border-purple-500 focus:ring-2 focus:ring-purple-500/20 disabled:opacity-60 dark:border-[#4B3A63] dark:bg-[#21182F] dark:text-gray-100"
                />
              </div>

              <div
                className={linking || !password ? "pointer-events-none opacity-50" : ""}
                aria-busy={linking}
              >
                <GoogleSignInButton
                  onCredential={handleGoogleCredential}
                  onError={handleGoogleError}
                  disabled={linking || !password}
                />
              </div>

              {linking && (
                <p role="status" className="mt-3 flex items-center justify-center gap-2 text-sm text-purple-700 dark:text-[#C4B5FD]">
                  <LoaderCircle size={17} className="animate-spin" />
                  Vinculando sua conta Google...
                </p>
              )}

              <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
                A senha confirma sua conta atual. O e-mail da conta Google precisa corresponder ao e-mail cadastrado.
              </p>
            </>
          )}

          {error && (
            <div role="alert" className="mt-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
              <AlertCircle size={18} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {success && (
            <div role="status" className="mt-4 flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950/40 dark:text-green-300">
              <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
              <span>{success}</span>
            </div>
          )}
        </section>
      </div>

      <section className="mt-5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-5 shadow-sm">
        <div className="mb-4 flex items-center gap-2 text-gray-900 dark:text-gray-100">
          <Mail size={19} className="text-purple-600 dark:text-[#A78BFA]" />
          <h2 className="font-semibold">Gmail para envio</h2>
        </div>

        <p className="mb-4 text-sm text-gray-600 dark:text-gray-400">
          Conecte a conta Gmail que será utilizada para enviar seus recibos e lembretes mensais aos responsáveis.
          Ela pode ser diferente da conta Google usada para entrar no sistema.
        </p>

        {demoAccount ? (
          <div className="rounded-lg border border-purple-200 bg-purple-50 p-4 text-sm text-purple-900 dark:border-purple-900 dark:bg-purple-950/40 dark:text-purple-200">
            <div className="flex items-center gap-2 font-semibold">
              <ShieldCheck size={18} />
              <span>Conexão indisponível</span>
            </div>
            <p className="mt-2">
              Contas de demonstração não podem conectar, trocar ou desconectar uma conta Gmail.
            </p>
          </div>
        ) : loadingGmail ? (
          <p role="status" className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
            <LoaderCircle size={17} className="animate-spin" />
            Consultando conexão Gmail...
          </p>
        ) : gmailConnection?.connected ? (
          <div className="rounded-lg border border-green-200 bg-green-50 p-4 dark:border-green-900 dark:bg-green-950/40">
            <div className="flex items-center gap-2 font-semibold text-green-800 dark:text-green-300">
              <CheckCircle2 size={19} />
              <span>Gmail conectado</span>
            </div>

            <p className="mt-2 text-sm text-green-800 dark:text-green-300">
              Conta remetente: <strong>{gmailConnection.gmail_email}</strong>
            </p>

            <p className="mt-1 text-xs text-green-700 dark:text-green-400">
              Esta conta será utilizada para enviar recibos e lembretes mensais.
            </p>

            <div className="mt-4 flex flex-wrap gap-3">
              <button
                type="button"
                onClick={handleConnectGmail}
                disabled={connectingGmail || disconnectingGmail}
                className="rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-purple-700 disabled:cursor-not-allowed disabled:opacity-60"
              >
                {connectingGmail ? "Aguarde..." : "Trocar conta Gmail"}
              </button>

              <button
                type="button"
                onClick={handleDisconnectGmail}
                disabled={connectingGmail || disconnectingGmail}
                className="flex items-center gap-2 rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-60 dark:border-[#4B3A63] dark:text-gray-200 dark:hover:bg-[#2B203A]"
              >
                {disconnectingGmail ? (
                  <LoaderCircle size={16} className="animate-spin" />
                ) : (
                  <Unplug size={16} />
                )}
                {disconnectingGmail ? "Desconectando..." : "Desconectar"}
              </button>
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950/40">
            <p className="text-sm text-amber-900 dark:text-amber-200">
              Nenhuma conta Gmail remetente está conectada. Conecte uma conta para habilitar o envio de recibos e lembretes.
            </p>

            <button
              type="button"
              onClick={handleConnectGmail}
              disabled={connectingGmail}
              className="mt-4 rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-purple-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {connectingGmail ? (
                <span className="flex items-center gap-2">
                  <LoaderCircle size={16} className="animate-spin" />
                  Iniciando conexão...
                </span>
              ) : (
                "Conectar conta Gmail"
              )}
            </button>
          </div>
        )}

        {gmailError && (
          <div role="alert" className="mt-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            <AlertCircle size={18} className="mt-0.5 shrink-0" />
            <span>{gmailError}</span>
          </div>
        )}

        {gmailSuccess && (
          <div role="status" className="mt-4 flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950/40 dark:text-green-300">
            <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
            <span>{gmailSuccess}</span>
          </div>
        )}
      </section>

      <section className="mt-5 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-5 shadow-sm">
        <div className="mb-2 flex items-center gap-2 text-gray-900 dark:text-gray-100">
          <Mail size={19} className="text-purple-600 dark:text-[#A78BFA]" />
          <h2 className="font-semibold">Lembretes de mensalidade</h2>
        </div>

        <p className="mb-4 text-sm text-gray-600 dark:text-gray-400">
          Escolha quando os responsáveis devem receber lembretes antes do vencimento das mensalidades.
          Você pode configurar até três prazos diferentes.
        </p>

        {loadingReminderSettings ? (
          <p role="status" className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
            <LoaderCircle size={17} className="animate-spin" />
            Carregando configurações dos lembretes...
          </p>
        ) : (
          <form onSubmit={handleSaveReminderSettings}>
            <div className="space-y-3">
              {reminderDays.map((day, index) => (
                <div
                  key={index}
                  className="flex items-center gap-3"
                >
                  <div className="flex-1">
                    <label
                      htmlFor={`reminder-day-${index}`}
                      className="mb-1.5 block text-sm font-medium text-gray-700 dark:text-gray-300"
                    >
                      {`Prazo ${index + 1}`}
                    </label>

                    <div className="flex items-center gap-2">
                      <input
                        id={`reminder-day-${index}`}
                        type="number"
                        min="1"
                        max="90"
                        step="1"
                        required
                        value={day}
                        onChange={(event) =>
                          handleReminderDayChange(index, event.target.value)
                        }
                        disabled={demoAccount || savingReminderSettings}
                        className="w-full max-w-36 rounded-lg border border-gray-300 bg-white px-3 py-2.5 text-sm text-gray-900 outline-none transition focus:border-purple-500 focus:ring-2 focus:ring-purple-500/20 disabled:cursor-not-allowed disabled:opacity-60 dark:border-[#4B3A63] dark:bg-[#21182F] dark:text-gray-100"
                      />
                      <span className="text-sm text-gray-600 dark:text-gray-400">
                        dias antes do vencimento
                      </span>
                    </div>
                  </div>

                  {reminderDays.length > 1 && !demoAccount && (
                    <button
                      type="button"
                      onClick={() => handleRemoveReminderDay(index)}
                      disabled={savingReminderSettings}
                      aria-label={`Remover prazo ${index + 1}`}
                      title="Remover prazo"
                      className="mt-6 rounded-lg border border-gray-300 p-2.5 text-gray-600 transition hover:bg-gray-50 hover:text-red-600 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#4B3A63] dark:text-gray-300 dark:hover:bg-[#2B203A]"
                    >
                      <Trash2 size={17} />
                    </button>
                  )}
                </div>
              ))}
            </div>

            <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
              Os prazos devem ser diferentes e estar entre 1 e 90 dias.
              Cada prazo pode ter até três tentativas de envio.
            </p>

            {demoAccount && (
              <div className="mt-4 rounded-lg border border-purple-200 bg-purple-50 p-3 text-sm text-purple-900 dark:border-purple-900 dark:bg-purple-950/40 dark:text-purple-200">
                <div className="flex items-center gap-2 font-semibold">
                  <ShieldCheck size={18} />
                  <span>Configuração somente para consulta</span>
                </div>
                <p className="mt-1">
                  Contas de demonstração não podem alterar os prazos dos lembretes.
                </p>
              </div>
            )}

            {!demoAccount && (
              <div className="mt-5 flex flex-wrap gap-3">
                {reminderDays.length < 3 && (
                  <button
                    type="button"
                    onClick={handleAddReminderDay}
                    disabled={savingReminderSettings}
                    className="flex items-center gap-2 rounded-lg border border-purple-300 px-4 py-2 text-sm font-medium text-purple-700 transition hover:bg-purple-50 disabled:cursor-not-allowed disabled:opacity-50 dark:border-[#6D5590] dark:text-[#C4B5FD] dark:hover:bg-[#2B203A]"
                  >
                    <Plus size={17} />
                    Adicionar prazo
                  </button>
                )}

                <button
                  type="submit"
                  disabled={savingReminderSettings}
                  className="flex items-center gap-2 rounded-lg bg-purple-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-purple-700 disabled:cursor-not-allowed disabled:opacity-60"
                >
                  {savingReminderSettings ? (
                    <>
                      <LoaderCircle size={17} className="animate-spin" />
                      Salvando...
                    </>
                  ) : (
                    "Salvar prazos"
                  )}
                </button>
              </div>
            )}

            {reminderError && (
              <div role="alert" className="mt-4 flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
                <AlertCircle size={18} className="mt-0.5 shrink-0" />
                <span>{reminderError}</span>
              </div>
            )}

            {reminderSuccess && (
              <div role="status" className="mt-4 flex items-start gap-2 rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-900 dark:bg-green-950/40 dark:text-green-300">
                <CheckCircle2 size={18} className="mt-0.5 shrink-0" />
                <span>{reminderSuccess}</span>
              </div>
            )}
          </form>
        )}
      </section>
    </section>
  );
}
