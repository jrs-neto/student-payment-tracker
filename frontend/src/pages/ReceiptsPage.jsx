import React, { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Download, Eye, FileText, Printer, ReceiptText, Send, X } from "lucide-react";
import api, { getApiErrorMessage } from "../services/api";
import { getDemoApi } from "../services/demoDataApi";
import { notifications } from "../services/notifications";
import { validateBrazilianDocument } from "../services/receiptValidation";
import { groupReceiptHistoryByIssueMonth, loadReceiptHistory, loadReceiptMonths, mergeReceiptHistory } from "../services/receiptPageData";
import { createInitialReceiptPageUiState, receiptPageUiReducer } from "../services/receiptPageState";
import { mergeIssuerProfileValues } from "../services/userDisplay";

const PREPOSITIONS = ["à", "a", "às", "ao", "aos"];
const PAYMENT_METHODS = [
  "Dinheiro",
  "Pix",
  "Cheque",
  "Transferência/Depósito",
  "Cartão de Crédito/Débito",
  "Boleto",
];

function todayInSaoPaulo() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
}

function formatMonth(month) {
  return `${String(month.month).padStart(2, "0")}/${month.year}`;
}

function formatMoney(value) {
  return Number(value || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

const emptyForm = () => ({
  amount_received: "0,00",
  payer_name: "",
  payer_type: "other",
  payer_document: "",
  preposition: "à",
  description: "Aulas de inglês",
  issuer_name: "",
  issuer_institution_name: "",
  issuer_document: "",
  issuer_phone: "",
  city: "",
  payment_date: todayInSaoPaulo(),
  payment_method: "Dinheiro",
  two_copies: false,
  recipient_email: "",
});

export default function ReceiptsPage({ demoMode = false, user = null, profile = null }) {
  const dataApi = demoMode ? getDemoApi(api) : api;
  const [months, setMonths] = useState([]);
  const [records, setRecords] = useState([]);
  const [history, setHistory] = useState([]);
  const [selectedStudent, setSelectedStudent] = useState(null);
  const [selectedMonthId, setSelectedMonthId] = useState("");
  const [selectedRecordId, setSelectedRecordId] = useState("");
  const [uiState, dispatchUi] = useReducer(receiptPageUiReducer, undefined, createInitialReceiptPageUiState);
  const { linked, historyOpen, expandedHistoryGroups } = uiState;
  const [form, setForm] = useState(() => emptyForm());
  const [loadingMonths, setLoadingMonths] = useState(true);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [loadingRecords, setLoadingRecords] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyReceiptId, setBusyReceiptId] = useState(null);
  const [error, setError] = useState("");
  const [monthsError, setMonthsError] = useState("");
  const [historyError, setHistoryError] = useState("");
  const [monthsRetry, setMonthsRetry] = useState(0);
  const [historyRetry, setHistoryRetry] = useState(0);
  const [preview, setPreview] = useState(null);
  const [emailReceipt, setEmailReceipt] = useState(null);
  const [recipientEmail, setRecipientEmail] = useState("");
  const previewFrame = useRef(null);
  const editedIssuerFields = useRef(new Set());

  const paidRecords = useMemo(() => records.filter((record) => record.is_paid === true), [records]);
  const historyGroups = useMemo(() => groupReceiptHistoryByIssueMonth(history), [history]);

  useEffect(() => () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
  }, [preview?.url]);

  useEffect(() => {
    let active = true;
    setLoadingMonths(true);
    setMonthsError("");
    loadReceiptMonths(dataApi)
      .then((monthData) => {
        if (active) setMonths(monthData);
      })
      .catch(async (loadError) => {
        if (active) setMonthsError(await getApiErrorMessage(loadError));
      })
      .finally(() => {
        if (active) setLoadingMonths(false);
      });
    return () => { active = false; };
  }, [dataApi, user?.name, monthsRetry]);

  useEffect(() => {
    setForm((current) => mergeIssuerProfileValues(current, profile, user?.name, editedIssuerFields.current));
  }, [profile, user?.name]);

  useEffect(() => {
    let active = true;
    setLoadingHistory(true);
    setHistoryError("");
    loadReceiptHistory(dataApi)
      .then((receiptData) => {
        if (active) setHistory((current) => mergeReceiptHistory(current, receiptData));
      })
      .catch(async (loadError) => {
        if (active) setHistoryError(await getApiErrorMessage(loadError));
      })
      .finally(() => {
        if (active) setLoadingHistory(false);
      });
    return () => { active = false; };
  }, [dataApi, historyRetry]);

  useEffect(() => {
    let active = true;
    async function loadMonthRecords() {
      if (!selectedMonthId) {
        setRecords([]);
        setSelectedRecordId("");
        return;
      }
      setLoadingRecords(true);
      setError("");
      try {
        const response = await dataApi.get(`/months/${selectedMonthId}/records`);
        if (active) setRecords(Array.isArray(response.data?.records) ? response.data.records : []);
      } catch (loadError) {
        if (active) {
          setRecords([]);
          setError(await getApiErrorMessage(loadError));
        }
      } finally {
        if (active) setLoadingRecords(false);
      }
    }
    loadMonthRecords();
    return () => { active = false; };
  }, [dataApi, selectedMonthId]);

  useEffect(() => {
    let active = true;

    async function loadStudentSuggestion() {
      const record = paidRecords.find(
        (entry) => String(entry.id) === String(selectedRecordId)
      );

      if (!record) {
        setSelectedStudent(null);
        setForm((current) => ({
          ...current,
          payer_type: "other",
          payer_name: "",
          payer_document: "",
        }));
        return;
      }

      setSelectedStudent(null);
      setForm((current) => ({
        ...current,
        payer_type: "other",
        payer_name: "",
        payer_document: "",
      }));

      try {
        const response = await dataApi.get(`/students/${record.student_id}`);
        if (!active) return;

        const student = response.data;
        const hasGuardian = Boolean(student.guardian_name?.trim());

        setSelectedStudent(student);

        setForm((current) => ({
          ...current,
          payer_type: hasGuardian ? "guardian" : "student",
          payer_name: hasGuardian
            ? student.guardian_name
            : student.name || record.student_name || "",
          payer_document: hasGuardian
            ? student.guardian_document || ""
            : student.student_document || "",
          recipient_email: student.guardian_email || student.email || "",
          amount_received: String(record.amount ?? "0").replace(".", ","),
        }));
      } catch (loadError) {
        if (active) {
          setError(
            `Não foi possível carregar os dados do aluno: ${await getApiErrorMessage(loadError)}`
          );
        }
      }
    }

    loadStudentSuggestion();

    return () => {
      active = false;
    };
  }, [dataApi, selectedRecordId]);

  function updateField(event) {
    const { name, value, type, checked } = event.target;
    editedIssuerFields.current.add(name);
    setForm((current) => ({ ...current, [name]: type === "checkbox" ? checked : value }));
  }

  function handlePayerTypeChange(event) {
    const payerType = event.target.value;

    if (payerType === "other") {
      setForm((current) => ({
        ...current,
        payer_type: "other",
        payer_name: "",
        payer_document: "",
      }));
      return;
    }

    if (!selectedStudent) return;

    const isGuardian = payerType === "guardian";

    setForm((current) => ({
      ...current,
      payer_type: payerType,
      payer_name: isGuardian
        ? selectedStudent.guardian_name || ""
        : selectedStudent.name || "",
      payer_document: isGuardian
        ? selectedStudent.guardian_document || ""
        : selectedStudent.student_document || "",
    }));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError("");
    if (linked && !selectedRecordId) {
      setError("Selecione uma mensalidade paga.");
      return;
    }
    const rawAmount = String(form.amount_received).trim().replace(/\s/g, "");
    const normalizedAmount = rawAmount.includes(",")
      ? rawAmount.replace(/\./g, "").replace(",", ".")
      : rawAmount;
    if (!/^\d{1,10}(\.\d{1,2})?$/.test(normalizedAmount) || Number(normalizedAmount) <= 0) {
      setError("Informe um valor maior que zero, com até 10 dígitos inteiros e duas casas decimais.");
      return;
    }
    if (!form.payer_name.trim() || !form.description.trim() || !form.issuer_name.trim() || !form.city.trim()) {
      setError("Preencha pagador, referente, emissor e cidade.");
      return;
    }
    if (!validateBrazilianDocument(form.payer_document)) {
      setError("O CPF/CNPJ do pagador é inválido.");
      return;
    }
    if (!validateBrazilianDocument(form.issuer_document)) {
      setError("O CPF/CNPJ do emissor é inválido.");
      return;
    }
    if (form.recipient_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.recipient_email.trim())) {
      setError("Informe um e-mail de destinatário válido.");
      return;
    }
    const payload = {
      monthly_record_id: linked ? Number(selectedRecordId) : null,
      ...form,
      amount_received: normalizedAmount,
      payer_name: form.payer_name.trim(),
      payer_type: form.payer_type,
      payer_document: form.payer_document.trim() || null,
      description: form.description.trim(),
      issuer_name: form.issuer_name.trim(),
      issuer_institution_name: form.issuer_institution_name.trim() || null,
      issuer_document: form.issuer_document.trim() || null,
      issuer_phone: form.issuer_phone.trim() || null,
      city: form.city.trim(),
      recipient_email: form.recipient_email.trim() || null,
    };
    setSaving(true);
    try {
      const response = await dataApi.post("/receipts", payload);
      setHistory((current) => [response.data, ...current]);
      notifications.success(`Recibo ${response.data.receipt_number || `#${response.data.id}`} emitido com sucesso.`);
      dispatchUi({ type: "select-linked" });
      setSelectedRecordId("");
      setSelectedStudent(null);
      setSelectedMonthId("");
      editedIssuerFields.current.clear();
      setForm(mergeIssuerProfileValues(emptyForm(), profile, user?.name, editedIssuerFields.current));
    } catch (submitError) {
      setError(await getApiErrorMessage(submitError));
    } finally {
      setSaving(false);
    }
  }

  async function downloadReceipt(receipt) {
    setError("");
    setBusyReceiptId(receipt.id);
    try {
      const response = await dataApi.get(`/receipts/${receipt.id}/pdf`, { responseType: "blob" });
      const blob = response.data instanceof Blob ? response.data : new Blob([response.data], { type: "application/pdf" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const simulated = blob.type.startsWith("text/");
      link.href = url;
      link.download = `${simulated ? "SIMULACAO-" : ""}recibo-${receipt.receipt_number || receipt.id}.${simulated ? "txt" : "pdf"}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      if (simulated) {
        notifications.warning("Arquivo de demonstração baixado; não é um documento oficialmente emitido.");
      } else {
        notifications.success("Recibo baixado com sucesso.");
      }
    } catch (downloadError) {
      setError(await getApiErrorMessage(downloadError));
    } finally {
      setBusyReceiptId(null);
    }
  }

  async function previewReceipt(receipt) {
    setError("");
    setBusyReceiptId(receipt.id);
    try {
      const response = await dataApi.get(`/receipts/${receipt.id}/pdf`, { responseType: "blob" });
      const blob = response.data instanceof Blob ? response.data : new Blob([response.data], { type: "application/pdf" });
      setPreview({ url: URL.createObjectURL(blob), simulated: blob.type.startsWith("text/"), receipt });
    } catch (previewError) {
      setError(await getApiErrorMessage(previewError));
    } finally {
      setBusyReceiptId(null);
    }
  }

  function sendReceipt(receipt) {
    setError("");
    setEmailReceipt(receipt);
    setRecipientEmail(receipt.recipient_email || "");
  }


  async function confirmEmailReceipt(event) {
    event.preventDefault();

    if (!emailReceipt || busyReceiptId === emailReceipt.id) return;

    const normalizedEmail = recipientEmail.trim();

    if (
      normalizedEmail.length > 320 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)
    ) {
      setError("Informe um e-mail de destinatário válido.");
      return;
    }

    setError("");
    setBusyReceiptId(emailReceipt.id);

    try {
      const response = await dataApi.post(
        `/receipts/${emailReceipt.id}/email`,
        { recipient_email: normalizedEmail },
      );

      if (response.data?.recipientEmailSaved !== false) {
        setHistory((current) =>
          current.map((receipt) =>
            receipt.id === emailReceipt.id
              ? { ...receipt, recipient_email: normalizedEmail }
              : receipt,
          ),
        );
      }

      notifications.success(
        response.data?.message || "Recibo enviado por e-mail.",
      );

      setEmailReceipt(null);
    } catch (sendError) {
      setError(
        `O recibo continua emitido. ${await getApiErrorMessage(sendError)}`,
      );
    } finally {
      setBusyReceiptId(null);
    }
  }


  const inputClass = "w-full rounded-lg border border-[var(--border-color)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-main)] outline-none focus:border-purple-500";
  const labelClass = "mb-1 block text-sm font-medium text-[var(--text-main)]";

  return (
    <div className="mx-auto max-w-6xl px-4 py-6 sm:px-6">
      <div className="mb-6 flex items-center gap-3">
        <ReceiptText className="text-purple-600 dark:text-purple-400" size={26} />
        <div>
          <h1 className="text-2xl font-bold">Recibos</h1>
          <p className="text-sm text-[var(--text-muted)]">Emita e consulte recibos de pagamento.</p>
        </div>
      </div>

      {demoMode && <div className="mb-4 rounded-lg border border-purple-200 bg-purple-50 p-3 text-sm text-purple-900 dark:border-purple-800 dark:bg-purple-950/30 dark:text-purple-100">Recibos e envios são simulados e ficam apenas nesta sessão. Os arquivos baixados não têm validade oficial.</div>}
      {error && <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">{error}</div>}

      <section className="mb-8 rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] p-4 shadow-sm sm:p-6">
        <h2 className="mb-4 text-lg font-semibold">Emitir recibo</h2>
        <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <fieldset className="sm:col-span-2 lg:col-span-3">
            <legend className="mb-2 text-sm font-medium">Tipo de recibo</legend>
            <div className="flex flex-wrap gap-4 text-sm">
              <label className="flex items-center gap-2"><input type="radio" name="receiptType" checked={linked} onChange={() => dispatchUi({ type: "select-linked" })} /> Vinculado a mensalidade paga</label>
              <label className="flex items-center gap-2"><input type="radio" name="receiptType" checked={!linked} onChange={() => { dispatchUi({ type: "select-independent" }); setSelectedRecordId(""); }} /> Independente</label>
            </div>
          </fieldset>
          {linked && <>
            {monthsError && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 sm:col-span-2 lg:col-span-3 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">Não foi possível carregar as competências: {monthsError} <button type="button" onClick={() => setMonthsRetry((attempt) => attempt + 1)} className="ml-2 font-semibold underline">Tentar novamente</button></div>}
            {loadingMonths && months.length === 0 && <p role="status" className="text-sm text-[var(--text-muted)]">Carregando competências...</p>}
            <label><span className={labelClass}>Competência</span><select className={inputClass} value={selectedMonthId} disabled={loadingMonths && months.length === 0} onChange={(event) => { setSelectedMonthId(event.target.value); setSelectedRecordId(""); }}><option value="">{loadingMonths && months.length === 0 ? "Carregando competências..." : "Selecione a competência"}</option>{months.map((month) => <option key={month.id} value={month.id}>{formatMonth(month)}</option>)}</select></label>
            <label className="sm:col-span-2"><span className={labelClass}>Mensalidade paga</span><select className={inputClass} value={selectedRecordId} disabled={!selectedMonthId || loadingRecords} onChange={(event) => setSelectedRecordId(event.target.value)}><option value="">{loadingRecords ? "Carregando..." : paidRecords.length ? "Selecione uma mensalidade" : "Nenhuma mensalidade paga nesta competência"}</option>{paidRecords.map((record) => <option key={record.id} value={record.id}>{record.student_name} · {formatMoney(record.amount)} · {record.due_date?.slice(0, 10)}</option>)}</select></label>
          </>}
          <label><span className={labelClass}>Valor recebido</span><input className={inputClass} name="amount_received" value={form.amount_received} onChange={updateField} inputMode="decimal" placeholder="0,00" required /></label>
          <label>
            <span className={labelClass}>Quem está pagando?</span>
            <select
              className={inputClass}
              name="payer_type"
              value={form.payer_type}
              onChange={handlePayerTypeChange}
              disabled={linked && !selectedStudent}
            >
              <option value="student">Aluno</option>
              <option value="guardian">Responsável</option>
              <option value="other">Outro</option>
            </select>
          </label>
          <label>
            <span className={labelClass}>Nome do pagador</span>
            <input
              className={inputClass}
              name="payer_name"
              value={form.payer_name}
              onChange={updateField}
              maxLength={150}
              readOnly={linked && Boolean(selectedStudent) && form.payer_type !== "other"}
              required
            />
          </label>

          <label>
            <span className={labelClass}>CPF/CNPJ do pagador (opcional)</span>
            <input
              className={inputClass}
              name="payer_document"
              value={form.payer_document}
              onChange={updateField}
              maxLength={18}
              readOnly={linked && Boolean(selectedStudent) && form.payer_type !== "other"}
            />
          </label>
          <label><span className={labelClass}>Preposição</span><select className={inputClass} name="preposition" value={form.preposition} onChange={updateField}>{PREPOSITIONS.map((option) => <option key={option}>{option}</option>)}</select></label>
          <label className="sm:col-span-2"><span className={labelClass}>Descrição do referente</span><input className={inputClass} name="description" value={form.description} onChange={updateField} maxLength={10000} required /></label>
          <label><span className={labelClass}>Nome do emissor</span><input className={inputClass} name="issuer_name" value={form.issuer_name} onChange={updateField} maxLength={150} required /></label>
          <label><span className={labelClass}>Nome da escola ou instituição (opcional)</span><input className={inputClass} name="issuer_institution_name" value={form.issuer_institution_name} onChange={updateField} maxLength={150} /></label>
          <label><span className={labelClass}>CPF/CNPJ do emissor (opcional)</span><input className={inputClass} name="issuer_document" value={form.issuer_document} onChange={updateField} maxLength={18} /></label>
          <label><span className={labelClass}>Telefone do emissor (opcional)</span><input className={inputClass} name="issuer_phone" value={form.issuer_phone} onChange={updateField} maxLength={32} /></label>
          <label><span className={labelClass}>Cidade</span><input className={inputClass} name="city" value={form.city} onChange={updateField} maxLength={150} required /></label>
          <label><span className={labelClass}>Data do pagamento</span><input className={inputClass} type="date" name="payment_date" value={form.payment_date} onChange={updateField} required /></label>
          <label><span className={labelClass}>Forma de pagamento</span><select className={inputClass} name="payment_method" value={form.payment_method} onChange={updateField}>{PAYMENT_METHODS.map((option) => <option key={option}>{option}</option>)}</select></label>
          <label className="sm:col-span-2"><span className={labelClass}>E-mail do destinatário (opcional; necessário para envio)</span><input className={inputClass} type="email" name="recipient_email" value={form.recipient_email} onChange={updateField} maxLength={320} /></label>
          <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" name="two_copies" checked={form.two_copies} onChange={updateField} /> Duas vias (duas páginas A4)</label>
          <div className="sm:col-span-2 lg:col-span-3"><button type="submit" disabled={saving} className="inline-flex items-center gap-2 rounded-lg bg-purple-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-purple-700 disabled:opacity-60"><FileText size={17} />{saving ? "Emitindo..." : "Emitir recibo"}</button></div>
        </form>
      </section>

      <section className="overflow-hidden rounded-xl border border-[var(--border-color)] bg-[var(--bg-surface)] shadow-sm">
        <button
          type="button"
          onClick={() => dispatchUi({ type: "toggle-history" })}
          aria-expanded={historyOpen}
          className="flex w-full cursor-pointer items-center justify-between bg-gray-100 px-6 py-4 text-left text-sm font-semibold text-gray-700 transition hover:bg-gray-200 focus:outline-none dark:bg-[#151021] dark:text-gray-200 dark:hover:bg-[#231935]"
        >
          <span className="flex items-center gap-2">
            {historyOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
            Histórico de recibos
          </span>
        </button>
        {historyOpen && <div className="space-y-4 border-t border-[var(--border-color)] p-4 sm:p-6">
          {historyError && <div role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">Não foi possível carregar o histórico: {historyError} <button type="button" onClick={() => setHistoryRetry((attempt) => attempt + 1)} className="ml-2 font-semibold underline">Tentar novamente</button></div>}
          {loadingHistory && history.length === 0 ? <p role="status" className="text-sm text-[var(--text-muted)]">Carregando histórico...</p> : history.length === 0 && !historyError ? <p className="rounded-lg bg-gray-50 p-4 text-sm text-[var(--text-muted)] dark:bg-white/5">Nenhum recibo emitido ainda.</p> : history.length === 0 ? null : (
            <div className="space-y-4">{historyGroups.map((group) => {
              const groupOpen = expandedHistoryGroups.has(group.key);
              return <section key={group.key} aria-label={`Recibos de ${group.label}`} className="overflow-hidden rounded-lg border border-[var(--border-color)]">
                <button
                  type="button"
                  onClick={() => dispatchUi({ type: "toggle-history-group", key: group.key })}
                  aria-expanded={groupOpen}
                  className="flex w-full flex-wrap items-center justify-between gap-2 bg-gray-50 px-4 py-3 text-left transition hover:bg-gray-100 dark:bg-[#151021] dark:hover:bg-[#231935]"
                >
                  <span className="flex items-center gap-2 font-semibold capitalize text-[var(--text-main)]">
                    {groupOpen ? <ChevronDown size={18} /> : <ChevronRight size={18} />}
                    {group.label}
                  </span>
                  <span className="text-sm text-[var(--text-muted)]">{group.count} {group.count === 1 ? "recibo" : "recibos"} · {formatMoney(group.totalCents / 100)}</span>
                </button>
                {groupOpen && <div className="space-y-3 border-t border-[var(--border-color)] p-3">{group.receipts.map((receipt) => <article key={receipt.id} className="flex flex-col gap-3 rounded-lg border border-[var(--border-color)] p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 flex-1"><p className="font-semibold">{receipt.receipt_number || `Recibo #${receipt.id}`} · {formatMoney(receipt.amount_received)}</p><p className="mt-1 truncate text-sm text-[var(--text-muted)]">Pagador: {receipt.payer_name} · {receipt.description}</p><p className="mt-1 text-xs text-[var(--text-muted)]">Data: {receipt.payment_date?.slice(0, 10)} · {receipt.payment_method}{receipt.monthly_record_id ? " · Vinculado a mensalidade" : " · Independente"}</p>
                    <details className="mt-2 text-xs text-[var(--text-muted)]">
                      <summary className="w-fit cursor-pointer font-medium">Ver dados do recibo</summary>
                      <div className="mt-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
                        <span>Documento do pagador: {receipt.payer_document || "Não informado"}</span>
                        <span>Preposição: {receipt.preposition}</span>
                        <span>Emissor: {receipt.issuer_name}</span>
                        <span>Escola ou instituição: {receipt.issuer_institution_name || "Não informada"}</span>
                        <span>Documento do emissor: {receipt.issuer_document || "Não informado"}</span>
                        <span>Telefone: {receipt.issuer_phone || "Não informado"}</span>
                        <span>Cidade: {receipt.city}</span>
                        <span>Destinatário: {receipt.recipient_email || "Não informado"}</span>
                        <span>Duas vias: {receipt.two_copies ? "Sim" : "Não"}</span>
                      </div>
                    </details>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2"><button type="button" onClick={() => previewReceipt(receipt)} disabled={busyReceiptId === receipt.id} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-color)] px-3 py-2 text-sm hover:bg-gray-50 disabled:opacity-60 dark:hover:bg-white/5"><Eye size={16} />Visualizar</button><button type="button" onClick={() => downloadReceipt(receipt)} disabled={busyReceiptId === receipt.id} className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-color)] px-3 py-2 text-sm hover:bg-gray-50 disabled:opacity-60 dark:hover:bg-white/5"><Download size={16} />Baixar</button><button type="button" onClick={() => sendReceipt(receipt)} disabled={busyReceiptId === receipt.id} title="Enviar por e-mail" className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3 py-2 text-sm text-white hover:bg-purple-700 disabled:cursor-not-allowed disabled:opacity-50"><Send size={16} />E-mail</button></div>
                </article>)}</div>}
              </section>;
            })}</div>
          )}
        </div>}
      </section>
      {emailReceipt && <div role="dialog" aria-modal="true" aria-labelledby="email-receipt-title" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4" onClick={(event) => { if (event.target === event.currentTarget && busyReceiptId !== emailReceipt.id) setEmailReceipt(null); }}>
        <form onSubmit={confirmEmailReceipt} className="w-full max-w-md rounded-xl bg-[var(--bg-surface)] p-5 shadow-xl">
          <header className="mb-4 flex items-center justify-between gap-3"><h2 id="email-receipt-title" className="text-lg font-semibold">Enviar recibo por e-mail</h2><button type="button" onClick={() => setEmailReceipt(null)} disabled={busyReceiptId === emailReceipt.id} aria-label="Fechar" className="rounded-lg p-2 hover:bg-gray-100 disabled:opacity-50 dark:hover:bg-white/10"><X size={18} /></button></header>
          <p className="mb-4 text-sm text-[var(--text-muted)]">Recibo {emailReceipt.receipt_number || `#${emailReceipt.id}`}</p>
          {error && <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">{error}</p>}
          <label htmlFor="receipt-recipient-email" className={labelClass}>E-mail do destinatário</label>
          <input id="receipt-recipient-email" className={inputClass} type="email" autoFocus required maxLength={320} value={recipientEmail} onChange={(event) => setRecipientEmail(event.target.value)} />
          <div className="mt-5 flex justify-end gap-2"><button type="button" disabled={busyReceiptId === emailReceipt.id} onClick={() => setEmailReceipt(null)} className="rounded-lg border border-[var(--border-color)] px-4 py-2 text-sm disabled:opacity-50">Cancelar</button><button type="submit" disabled={busyReceiptId === emailReceipt.id || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipientEmail.trim()) || recipientEmail.trim().length > 320} className="inline-flex items-center gap-2 rounded-lg bg-purple-600 px-4 py-2 text-sm font-semibold text-white hover:bg-purple-700 disabled:opacity-50"><Send size={16} />{busyReceiptId === emailReceipt.id ? "Enviando..." : "Enviar"}</button></div>
        </form>
      </div>}
      {preview && <div role="dialog" aria-modal="true" aria-label="Visualização do recibo" className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 sm:p-6" onClick={(event) => { if (event.target === event.currentTarget) setPreview(null); }}>
        <section className="flex h-[95vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-[var(--bg-surface)] shadow-xl">
          <header className="flex items-center justify-between gap-3 border-b border-[var(--border-color)] p-3 sm:p-4"><div><h2 className="font-semibold">Visualização do recibo</h2>{preview.simulated && <p className="text-sm font-medium text-amber-700 dark:text-amber-300">SIMULAÇÃO — arquivo sem validade oficial</p>}</div><div className="flex gap-2"><button type="button" onClick={() => previewFrame.current?.contentWindow?.print()} disabled={preview.simulated} className="inline-flex items-center gap-1 rounded-lg border border-[var(--border-color)] px-3 py-2 text-sm disabled:opacity-50"><Printer size={16} />Imprimir</button><button type="button" onClick={() => setPreview(null)} aria-label="Fechar visualização" className="rounded-lg p-2 hover:bg-gray-100 dark:hover:bg-white/10"><X size={18} /></button></div></header>
          {preview.simulated && <p className="bg-amber-50 px-4 py-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-100">Este conteúdo é uma demonstração; não é um documento emitido oficialmente.</p>}
          <iframe ref={previewFrame} title="PDF do recibo" src={preview.url} className="min-h-0 flex-1 bg-gray-100" />
        </section>
      </div>}
    </div>
  );
}
