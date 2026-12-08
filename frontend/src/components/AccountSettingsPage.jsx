import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Link2,
  LoaderCircle,
  Mail,
  ShieldCheck,
  UserRound,
  Unplug,
} from "lucide-react";

import GoogleSignInButton from "./GoogleSignInButton";
import { authService } from "../services/authService";
import { gmailConnectionService } from "../services/gmailConnectionService";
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
    </section>
  );
}
