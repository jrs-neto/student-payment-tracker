import jwt from "jsonwebtoken";
import pool from "../../src/config/database.js";
import { executeStudentTool } from "../../src/ai/tools/studentTools.js";
import { executePaymentTool } from "../../src/ai/tools/paymentTools.js";

const BASE_URL = "http://127.0.0.1:3000";

// Cores e formatação para o console
const colors = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  cyan: "\x1b[36m",
  bold: "\x1b[1m",
};

let passedCount = 0;
let failedCount = 0;
let skippedCount = 0;

const skipGeminiIntegration = process.env.SKIP_GEMINI_INTEGRATION === "true";

const failures = [];

// Rastreamento estrito de entidades criadas pela suíte para limpeza segura
const createdMonthlyRecordIds = [];
const createdReferenceMonthIds = [];
const createdStudentIds = [];
const createdUserIds = [];
let preexistingSnapshot = null;
const uncertainRegistrationEmails = new Set();

function rememberCreatedId(target, value) {
  const id = Number(value);
  if (Number.isSafeInteger(id) && id > 0) target.push(id);
}

async function trackSuccessfulCreation(path, method, status, data) {
  if (status < 200 || status >= 300 || method !== "POST") return;

  if (path === "/api/auth/register" && Number.isSafeInteger(data?.user?.id)) {
    rememberCreatedId(createdUserIds, data.user.id);
    return;
  }

  if (path === "/api/students") {
    rememberCreatedId(createdStudentIds, data?.id);
    return;
  }

  if (path === "/api/months") {
    rememberCreatedId(createdReferenceMonthIds, data?.id);
    return;
  }

  if (path === "/api/months/copy") {
    const monthId = data?.target_reference_month?.id;
    rememberCreatedId(createdReferenceMonthIds, monthId);
    return;
  }

  if (/^\/api\/months\/\d+\/records$/.test(path)) {
    rememberCreatedId(createdMonthlyRecordIds, data?.id);
  }
}

function mentionsStudentCount(text, count) {
  if (typeof text !== "string" || !Number.isInteger(count) || count < 0) {
    return false;
  }

  const normalizedText = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[*_`~]/g, "")
    .toLowerCase();

  const numberWords = {
    0: ["zero", "nenhum", "nenhuma"],
    1: ["um", "uma", "1"],
    2: ["dois", "duas", "2"],
    3: ["tres", "3"],
    4: ["quatro", "4"],
    5: ["cinco", "5"],
    6: ["seis", "6"],
    7: ["sete", "7"],
    8: ["oito", "8"],
    9: ["nove", "9"],
    10: ["dez", "10"],
    11: ["onze", "11"],
    12: ["doze", "12"],
    13: ["treze", "13"],
    14: ["quatorze", "catorze", "14"],
    15: ["quinze", "15"],
    16: ["dezesseis", "16"],
    17: ["dezessete", "17"],
    18: ["dezoito", "18"],
    19: ["dezenove", "19"],
    20: ["vinte", "20"],
  };

  const numberForms = [...new Set([String(count), ...(numberWords[count] || [])])];

  const studentTerms = "(?:alunos?|estudantes?)";

  return numberForms.some((number) => {
    const escapedNumber = number.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

    const numberBeforeTerm = new RegExp(`\\b${escapedNumber}\\b\\s*(?:de\\s+)?${studentTerms}\\b`, "i");

    const termBeforeNumber = new RegExp(
      `\\b${studentTerms}\\b\\s*(?:cadastrados?\\s*)?[:\\-]?\\s*\\b${escapedNumber}\\b`,
      "i",
    );

    return numberBeforeTerm.test(normalizedText) || termBeforeNumber.test(normalizedText);
  });
}

function logSection(title) {
  console.log(
    `\n${colors.bold}${colors.cyan}======================================================================${colors.reset}`,
  );
  console.log(`${colors.bold}${colors.cyan}  ${title}${colors.reset}`);
  console.log(
    `${colors.bold}${colors.cyan}======================================================================${colors.reset}\n`,
  );
}

function assert(condition, testId, description, details = "") {
  if (condition) {
    passedCount++;
    console.log(`  ${colors.green}[PASS]${colors.reset} ${colors.bold}${testId}:${colors.reset} ${description}`);
  } else {
    failedCount++;
    const message = `[FAIL] ${testId}: ${description} ${details ? "- " + details : ""}`;
    failures.push(message);
    console.log(`  ${colors.red}[FAIL]${colors.reset} ${colors.bold}${testId}:${colors.reset} ${description}`);
    if (details) {
      console.log(`         ${colors.red}↳ Detalhe: ${details}${colors.reset}`);
    }
  }
}

/**
 * Cliente HTTP com controle de timeout e cabeçalho de simulação de IP.
 * Se o tempo limite for excedido, retorna status 408 com timedOut: true.
 */
async function request(path, options = {}) {
  const url = `${BASE_URL}${path}`;

  const headers = {
    "Content-Type": "application/json",
    ...(options.headers || {}),
  };

  // Se não foi especificado um X-Forwarded-For, utiliza um IP de teste padrão para isolar o rate limiter
  if (!headers["X-Forwarded-For"] && !headers["x-forwarded-for"]) {
    headers["X-Forwarded-For"] = options.simulatedIp || "10.10.10.1";
  }

  // Timeout padrão: 15 segundos para rotas convencionais, 30 segundos para o assistente Gemini
  const timeoutMs = options.timeoutMs || (path.startsWith("/api/assistant") ? 30000 : 15000);

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      method: options.method || "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: controller.signal,
    });

    let data = null;

    try {
      data = await response.json();
    } catch {
      data = null;
    }

    try {
      await trackSuccessfulCreation(path, options.method || "GET", response.status, data);
    } catch (trackingError) {
      console.error("Falha ao registrar entidade criada pela requisição:", trackingError.message);
    }

    return {
      status: response.status,
      headers: response.headers,
      data,
      timedOut: false,
    };
  } catch (err) {
    if (path === "/api/auth/register" && typeof options.body?.email === "string") {
      uncertainRegistrationEmails.add(options.body.email.trim().toLowerCase());
    }

    if (err.name === "AbortError" || controller.signal.aborted) {
      return {
        status: 408,
        headers: new Headers(),
        data: {
          error: {
            status: 408,
            message: `Requisição HTTP para ${path} excedeu o tempo limite de ${timeoutMs}ms.`,
          },
        },
        timedOut: true,
      };
    }

    // Diagnóstico detalhado de falhas de comunicação HTTP
    console.error("\n[FALHA NA REQUISIÇÃO HTTP]");
    console.error("Rota:", path);
    console.error("URL:", url);
    console.error("Tipo do erro:", err.name);
    console.error("Mensagem:", err.message);

    if (err.cause) {
      console.error("Causa original:", err.cause.message || err.cause);
      console.error("Código da causa:", err.cause.code || "Não informado");
      console.error("Tipo da causa:", err.cause.name || "Não informado");
    }

    console.error("Stack:", err.stack);

    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Proteção do ambiente de banco de dados.
 * Permite exclusivamente o banco PostgreSQL local de testes.
 * Nunca exibe credenciais, senhas ou a string de conexão nos logs.
 */

async function verifyDatabaseEnvironment() {
  const expectedDatabase = "student_payment_tracker_test";

  console.log(`${colors.yellow}Verificando identificação do banco de dados local de testes...${colors.reset}`);

  const query = `
    SELECT
      current_database() AS db_name,
      current_setting('neon.endpoint_id', true) AS endpoint_id,
      current_setting('neon.branch_id', true) AS branch_id
  `;

  const { rows } = await pool.query(query);
  const current = rows[0];

  const databaseMatches = current?.db_name === expectedDatabase;
  const isLocalDatabase = current?.endpoint_id == null && current?.branch_id == null;

  if (!databaseMatches || !isLocalDatabase) {
    console.error(
      `${colors.red}${colors.bold}[ABORTADO] O banco conectado não corresponde ao ambiente local autorizado.${colors.reset}`,
    );

    console.error(
      `${colors.red}Banco permitido: '${expectedDatabase}', endpoint_id: NULL, branch_id: NULL.${colors.reset}`,
    );

    console.error(
      `${colors.red}Banco obtido: '${current?.db_name ?? "indisponível"}', endpoint_id: '${current?.endpoint_id ?? "NULL"}', branch_id: '${current?.branch_id ?? "NULL"}'.${colors.reset}`,
    );

    throw new Error("Ambiente inválido para execução da suíte de testes. Abortando imediatamente.");
  }

  console.log(`  ${colors.green}Ambiente confirmado: PostgreSQL local (${expectedDatabase}).${colors.reset}`);

  return true;
}

async function verifyV14Schema() {
  const query = `
    SELECT table_name, column_name
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND (
        (table_name = 'students' AND column_name IN ('student_document', 'guardian_document'))
        OR
        (table_name = 'receipts' AND column_name = 'payer_type')
      )
  `;

  const { rows } = await pool.query(query);

  if (rows.length !== 3) {
    throw new Error(
      "Schema V14 ausente ou incompleto. Aplique a migration V14 no banco local de testes antes de executar esta suíte.",
    );
  }

  console.log(`${colors.green}  Schema V14 confirmado: documentos de alunos e tipo de pagador.${colors.reset}`);

  return true;
}

/**
 * Captura um snapshot dos dados preexistentes relevantes para validação de integridade.
 * Inclui fingerprint criptográfico de campos sensíveis (password_hash via md5) sem expor senhas.
 */

async function capturePreexistingSnapshot() {
  const usersRes = await pool.query(`
    SELECT
      id,
      name,
      email,
      created_at,
      claimed_at,
      md5(coalesce(password_hash, '')) AS pwd_fingerprint
    FROM users
    ORDER BY id ASC
  `);

  const studentsRes = await pool.query(`
    SELECT
      id,
      name,
      guardian_name,
      guardian_email,
      email,
      student_document,
      guardian_document,
      is_active,
      user_id,
      created_at
    FROM students
    ORDER BY id ASC
  `);

  const monthsRes = await pool.query(`
    SELECT
      id,
      year,
      month,
      user_id,
      created_at
    FROM reference_months
    ORDER BY id ASC
  `);

  const recordsRes = await pool.query(`
    SELECT
      id,
      student_id,
      reference_month_id,
      student_name,
      amount,
      due_date,
      is_paid,
      user_id,
      created_at
    FROM monthly_records
    ORDER BY id ASC
  `);

  return {
    users: usersRes.rows,
    students: studentsRes.rows,
    months: monthsRes.rows,
    records: recordsRes.rows,
  };
}

/**
 * Rotina robusta de limpeza de registros temporários.
 * Respeita a ordem estrita de FKs: records -> months -> students -> users.
 * Protege explicitamente os IDs preexistentes (1, 3, 4) e confirma contagens.
 */

async function runSafeCleanup(createdUserEmails = []) {
  console.log(
    `\n${colors.yellow}Realizando limpeza segura dos dados temporários criados exclusivamente pela suíte...${colors.reset}`,
  );

  const expectedDatabase = "student_payment_tracker_test";

  const exactEmails = [
    ...new Set(createdUserEmails.map((email) => String(email).trim().toLowerCase()).filter(Boolean)),
  ];

  const snapshotIsValid =
    preexistingSnapshot &&
    Array.isArray(preexistingSnapshot.users) &&
    Array.isArray(preexistingSnapshot.students) &&
    Array.isArray(preexistingSnapshot.months) &&
    Array.isArray(preexistingSnapshot.records);

  const preexistingIds = {
    users: new Set((preexistingSnapshot?.users || []).map((row) => Number(row.id))),
    students: new Set((preexistingSnapshot?.students || []).map((row) => Number(row.id))),
    months: new Set((preexistingSnapshot?.months || []).map((row) => Number(row.id))),
    records: new Set((preexistingSnapshot?.records || []).map((row) => Number(row.id))),
  };

  const uniqueIds = (ids) => [...new Set(ids.map(Number))];

  const requestedIds = {
    users: uniqueIds(createdUserIds),
    students: uniqueIds(createdStudentIds),
    months: uniqueIds(createdReferenceMonthIds),
    records: uniqueIds(createdMonthlyRecordIds),
  };

  let safeUserIds = [];
  let safeStudentIds = [];
  let safeMonthIds = [];
  let safeMonthlyRecordIds = [];

  let cleanupFailed = false;
  let cleanupAuthorized = false;
  let client;
  let transactionStarted = false;
  let discardClient = null;

  try {
    if (!snapshotIsValid) {
      throw new Error("Snapshot inicial ausente ou incompleto. Limpeza cancelada por segurança.");
    }

    if (exactEmails.length === 0) {
      throw new Error("Nenhum e-mail de conta temporária foi informado. Limpeza cancelada por segurança.");
    }

    client = await pool.connect();

    // Confirma o ambiente na mesma conexão que executará os DELETEs.
    const environmentResult = await client.query(`
      SELECT
        current_database() AS db_name,
        current_setting('neon.endpoint_id', true) AS endpoint_id,
        current_setting('neon.branch_id', true) AS branch_id
    `);

    const current = environmentResult.rows[0];

    const databaseMatches = current?.db_name === expectedDatabase;
    const isLocalDatabase = current?.endpoint_id == null && current?.branch_id == null;

    if (!databaseMatches || !isLocalDatabase) {
      throw new Error(`Limpeza bloqueada: conexão não autorizada. Banco: ${current?.db_name ?? "indisponível"}.`);
    }

    cleanupAuthorized = true;

    await client.query("BEGIN");
    transactionStarted = true;

    // Bloqueia somente as contas temporárias identificadas pelos e-mails exatos.
    const usersResult = await client.query(
      `SELECT id, email, is_demo
         FROM users
        WHERE email = ANY($1::text[])
        ORDER BY id
        FOR UPDATE`,
      [exactEmails],
    );

    const userById = new Map(usersResult.rows.map((row) => [Number(row.id), row]));

    const userIdByEmail = new Map(usersResult.rows.map((row) => [row.email.toLowerCase(), Number(row.id)]));

    safeUserIds = usersResult.rows.map((row) => Number(row.id));

    for (const row of usersResult.rows) {
      if (
        preexistingIds.users.has(Number(row.id)) ||
        [1, 3, 4].includes(Number(row.id)) ||
        row.is_demo !== false ||
        !exactEmails.includes(row.email.toLowerCase())
      ) {
        throw new Error(`Conta temporária não comprovada para limpeza (ID ${row.id}).`);
      }
    }

    for (const id of requestedIds.users) {
      if (!Number.isSafeInteger(id) || id <= 0 || preexistingIds.users.has(id) || !userById.has(id)) {
        throw new Error(`ID de usuário rastreado ausente ou inseguro: ${id}.`);
      }
    }

    for (const email of uncertainRegistrationEmails) {
      if (exactEmails.includes(email.toLowerCase()) && !userIdByEmail.has(email.toLowerCase())) {
        throw new Error(`Cadastro com resposta incerta ainda não pode ser atribuído com segurança: ${email}.`);
      }
    }

    // Recupera todos os filhos pertencentes às contas temporárias.
    const studentsResult = await client.query(
      `SELECT id, user_id
         FROM students
        WHERE user_id = ANY($1::int[])
        ORDER BY id`,
      [safeUserIds],
    );

    const monthsResult = await client.query(
      `SELECT id, user_id
         FROM reference_months
        WHERE user_id = ANY($1::int[])
        ORDER BY id`,
      [safeUserIds],
    );

    const studentById = new Map(studentsResult.rows.map((row) => [Number(row.id), row]));

    const monthById = new Map(monthsResult.rows.map((row) => [Number(row.id), row]));

    safeStudentIds = [...studentById.keys()];
    safeMonthIds = [...monthById.keys()];

    // Busca registros por proprietário e também pelas referências.
    const recordsResult = await client.query(
      `SELECT id, user_id, student_id, reference_month_id
         FROM monthly_records
        WHERE user_id = ANY($1::int[])
           OR student_id = ANY($2::int[])
           OR reference_month_id = ANY($3::int[])
        ORDER BY id`,
      [safeUserIds, safeStudentIds, safeMonthIds],
    );

    const recordById = new Map(recordsResult.rows.map((row) => [Number(row.id), row]));

    safeMonthlyRecordIds = [...recordById.keys()];

    const validateOwnedRows = (rows, existingIds, entityName) => {
      for (const row of rows) {
        const id = Number(row.id);

        if (!Number.isSafeInteger(id) || id <= 0 || existingIds.has(id)) {
          throw new Error(`${entityName} preexistente ou com ID inválido detectado: ${row.id}.`);
        }

        if (!userById.has(Number(row.user_id))) {
          throw new Error(`${entityName} associado a usuário fora do conjunto temporário: ${row.id}.`);
        }
      }
    };

    validateOwnedRows(studentsResult.rows, preexistingIds.students, "Aluno");

    validateOwnedRows(monthsResult.rows, preexistingIds.months, "Competência");

    validateOwnedRows(recordsResult.rows, preexistingIds.records, "Mensalidade");

    // Confirma que todos os IDs rastreados realmente pertencem às contas temporárias.
    for (const id of requestedIds.students) {
      if (!Number.isSafeInteger(id) || id <= 0 || preexistingIds.students.has(id) || !studentById.has(id)) {
        throw new Error(`ID de aluno rastreado ausente ou inseguro: ${id}.`);
      }
    }

    for (const id of requestedIds.months) {
      if (!Number.isSafeInteger(id) || id <= 0 || preexistingIds.months.has(id) || !monthById.has(id)) {
        throw new Error(`ID de competência rastreado ausente ou inseguro: ${id}.`);
      }
    }

    for (const id of requestedIds.records) {
      if (!Number.isSafeInteger(id) || id <= 0 || preexistingIds.records.has(id) || !recordById.has(id)) {
        throw new Error(`ID de mensalidade rastreado ausente ou inseguro: ${id}.`);
      }
    }

    // Valida a propriedade de todas as dependências antes de excluir.
    for (const row of recordsResult.rows) {
      const ownerId = Number(row.user_id);
      const student = studentById.get(Number(row.student_id));
      const month = monthById.get(Number(row.reference_month_id));

      if (
        !userById.has(ownerId) ||
        !student ||
        !month ||
        Number(student.user_id) !== ownerId ||
        Number(month.user_id) !== ownerId
      ) {
        throw new Error(`Dependência mensal fora da propriedade temporária esperada (registro ${row.id}).`);
      }
    }

    // Todos os registros encontrados foram validados.
    const recordsDeleted = await client.query("DELETE FROM monthly_records WHERE id = ANY($1::int[])", [
      safeMonthlyRecordIds,
    ]);

    console.log(`  - Mensalidades temporárias removidas: ${recordsDeleted.rowCount}.`);

    const monthsDeleted = await client.query("DELETE FROM reference_months WHERE id = ANY($1::int[])", [safeMonthIds]);

    console.log(`  - Competências temporárias removidas: ${monthsDeleted.rowCount}.`);

    const studentsDeleted = await client.query("DELETE FROM students WHERE id = ANY($1::int[])", [safeStudentIds]);

    console.log(`  - Alunos temporários removidos: ${studentsDeleted.rowCount}.`);

    const usersDeleted = await client.query(
      `DELETE FROM users
        WHERE id = ANY($1::int[])
          AND email = ANY($2::text[])
          AND is_demo = FALSE`,
      [safeUserIds, exactEmails],
    );

    if (usersDeleted.rowCount !== safeUserIds.length) {
      throw new Error(`Divergência na exclusão de usuários: ${usersDeleted.rowCount}/${safeUserIds.length}.`);
    }

    await client.query("COMMIT");
    transactionStarted = false;

    console.log(`  ${colors.green}Transação de limpeza confirmada com sucesso.${colors.reset}`);
  } catch (cleanErr) {
    cleanupFailed = true;

    console.error("  - Falha na limpeza transacional:", cleanErr.message);

    failures.push(`[CLEANUP_FAIL] Falha na limpeza transacional: ${cleanErr.message}`);

    failedCount++;

    if (client && transactionStarted) {
      try {
        await client.query("ROLLBACK");
        transactionStarted = false;

        console.log(`  ${colors.yellow}Transação revertida (ROLLBACK).${colors.reset}`);
      } catch (rollbackErr) {
        discardClient = rollbackErr;

        console.error("  - Falha ao executar ROLLBACK; conexão será descartada:", rollbackErr.message);
      }
    }
  } finally {
    if (client) {
      client.release(discardClient || undefined);
    }
  }

  // Não consulta nem tenta validar resíduos se o ambiente não foi autorizado.
  if (cleanupAuthorized) {
    try {
      const residualResult = await pool.query(
        `
          WITH temporary_users AS (
            SELECT id
              FROM users
             WHERE email = ANY($1::text[])
          )
          SELECT
            (SELECT COUNT(*)
               FROM users
              WHERE email = ANY($1::text[])
                 OR id = ANY($2::int[])) AS users,

            (SELECT COUNT(*)
               FROM students
              WHERE user_id IN (SELECT id FROM temporary_users)
                 OR id = ANY($3::int[])) AS students,

            (SELECT COUNT(*)
               FROM reference_months
              WHERE user_id IN (SELECT id FROM temporary_users)
                 OR id = ANY($4::int[])) AS temporary_months,

            (SELECT COUNT(*)
               FROM monthly_records
              WHERE user_id IN (SELECT id FROM temporary_users)
                 OR id = ANY($5::int[])
                 OR student_id = ANY($3::int[])
                 OR reference_month_id = ANY($4::int[])) AS temporary_records
        `,
        [exactEmails, requestedIds.users, requestedIds.students, requestedIds.months, requestedIds.records],
      );

      const residuals = residualResult.rows[0];

      const residualCount = Object.values(residuals).reduce((total, value) => total + Number(value), 0);

      assert(
        residualCount === 0 && !cleanupFailed,
        "TEST 8.2",
        "Verificação pós-limpeza: dados temporários removidos e dados preexistentes preservados",
        residualCount === 0 && !cleanupFailed
          ? "0 registros residuais"
          : `Resíduos: ${JSON.stringify(residuals)}. Limpeza falhou: ${cleanupFailed}`,
      );
    } catch (verifyErr) {
      failures.push(`[CLEANUP_VERIFY_FAIL] Falha ao consultar registros residuais: ${verifyErr.message}`);

      failedCount++;
    }
  } else {
    console.error(
      `${colors.red}Verificação pós-limpeza ignorada: ambiente não autorizado ou snapshot inválido.${colors.reset}`,
    );
  }

  // O pool é encerrado mesmo se a limpeza ou sua verificação falhar.
  try {
    await pool.end();

    console.log("  - Conexão do pool PostgreSQL encerrada com sucesso.");
  } catch (poolErr) {
    console.error("  - Erro ao encerrar o pool PostgreSQL:", poolErr.message);
  }
}

async function runAuditSuite() {
  console.log(`${colors.bold}${colors.blue}INICIANDO SUÍTE DE TESTES DE INTEGRAÇÃO MULTIUSUÁRIO${colors.reset}`);
  console.log(`Alvo HTTP: ${BASE_URL}`);
  console.log(`Data/Hora: ${new Date().toISOString()}\n`);

  let executionError = null;

  const timestamp = Date.now();
  const testUserAEmail = `audit.temp.a.${timestamp}@test.local`;
  const testUserBEmail = `audit.temp.b.${timestamp}@test.local`;
  const testUserPassword = "PasswordSegura123!";

  let tokenUserA = null;
  let tokenUserB = null;
  let userAId = null;
  let userBId = null;
  let userBCreatedSuccessfully = false;

  let tokenUser3 = null;
  let tokenUser4 = null;
  let user3Authenticated = false;
  let user4Authenticated = false;

  try {
    // ======================================================================
    // ETAPA PREPARATÓRIA: VERIFICAÇÃO DO BANCO E SNAPSHOT INICIAL
    // ======================================================================
    await verifyDatabaseEnvironment();
    await verifyV14Schema();

    // Snapshot inicial dos dados preexistentes
    preexistingSnapshot = await capturePreexistingSnapshot();

    // ======================================================================
    // SUÍTE 1: AUTENTICAÇÃO JWT E CADASTRO
    // ======================================================================
    logSection("SUÍTE 1: AUTENTICAÇÃO JWT E CADASTRO");

    // 1.1 Cadastro com nome vazio
    {
      const res = await request("/api/auth/register", {
        method: "POST",
        simulatedIp: "10.1.1.1",
        body: { name: "   ", email: `valido.${timestamp}@test.local`, password: testUserPassword },
      });
      assert(
        res.status === 400 && res.data?.error?.status === 400 && typeof res.data?.error?.message === "string",
        "TEST 1.1",
        "Cadastro com nome vazio deve retornar HTTP 400 e envelope padronizado",
        `Status: ${res.status}`,
      );
    }

    // 1.2 Cadastro com e-mail inválido
    {
      const res = await request("/api/auth/register", {
        method: "POST",
        simulatedIp: "10.1.1.2",
        body: { name: "Usuario Teste", email: "email-invalido", password: testUserPassword },
      });
      assert(
        res.status === 400 && res.data?.error?.status === 400,
        "TEST 1.2",
        "Cadastro com e-mail sem formato válido deve retornar HTTP 400",
        `Status: ${res.status}`,
      );
    }

    // 1.3 Cadastro com senha curta (< 8 caracteres)
    {
      const res = await request("/api/auth/register", {
        method: "POST",
        simulatedIp: "10.1.1.3",
        body: { name: "Usuario Teste", email: `curta.${timestamp}@test.local`, password: "123" },
      });
      assert(
        res.status === 400 && res.data?.error?.status === 400,
        "TEST 1.3",
        "Cadastro com senha < 8 caracteres deve retornar HTTP 400",
        `Status: ${res.status}`,
      );
    }

    // 1.4 Cadastro com senha longa (> 72 bytes)
    {
      const longPassword = "A".repeat(73);
      const res = await request("/api/auth/register", {
        method: "POST",
        simulatedIp: "10.1.1.4",
        body: { name: "Usuario Teste", email: `longa.${timestamp}@test.local`, password: longPassword },
      });
      assert(
        res.status === 400 && res.data?.error?.status === 400,
        "TEST 1.4",
        "Cadastro com senha > 72 bytes deve retornar HTTP 400",
        `Status: ${res.status}`,
      );
    }

    // 1.5 Cadastro válido de novo usuário (User A)
    {
      const res = await request("/api/auth/register", {
        method: "POST",
        simulatedIp: "10.1.1.5",
        body: { name: "Auditoria User A", email: testUserAEmail, password: testUserPassword },
      });

      const user = res.data?.user;
      tokenUserA = res.data?.token;
      userAId = user?.id;

      if (userAId) createdUserIds.push(userAId);

      assert(
        res.status === 201 &&
          typeof tokenUserA === "string" &&
          tokenUserA.length > 20 &&
          Number.isInteger(userAId) &&
          userAId > 0 &&
          user?.email === testUserAEmail.toLowerCase() &&
          user?.name === "Auditoria User A" &&
          user.password_hash === undefined,
        "TEST 1.5",
        "Cadastro válido do Usuário A retorna HTTP 201, token JWT, ID válido e sem password_hash",
        `Status: ${res.status}, user_id: ${userAId}`,
      );
    }

    // 1.6 Cadastro válido de usuário auxiliar (User B) com validação estrita
    {
      const res = await request("/api/auth/register", {
        method: "POST",
        simulatedIp: "10.1.1.6",
        body: { name: "Auditoria User B", email: testUserBEmail, password: testUserPassword },
      });

      const userB = res.data?.user;
      tokenUserB = res.data?.token;
      userBId = userB?.id;

      const isRegistrationBValid =
        res.status === 201 &&
        typeof tokenUserB === "string" &&
        tokenUserB.length > 20 &&
        Number.isInteger(userBId) &&
        userBId > 0 &&
        userB?.email === testUserBEmail.toLowerCase() &&
        userB?.name === "Auditoria User B" &&
        userB.password_hash === undefined;

      if (userBId) {
        createdUserIds.push(userBId);
      }
      userBCreatedSuccessfully = isRegistrationBValid;

      assert(
        isRegistrationBValid,
        "TEST 1.6",
        "Cadastro válido do Usuário B retorna HTTP 201, token JWT, ID válido e sem password_hash",
        `Status: ${res.status}, user_id: ${userBId}`,
      );
    }

    // 1.7 Cadastro duplicado com mesmo e-mail
    {
      const res = await request("/api/auth/register", {
        method: "POST",
        simulatedIp: "10.1.1.7",
        body: { name: "Outro Nome", email: testUserAEmail, password: testUserPassword },
      });
      assert(
        res.status === 409 && res.data?.error?.status === 409,
        "TEST 1.7",
        "Tentativa de cadastro com e-mail já existente deve retornar HTTP 409",
        `Status: ${res.status}`,
      );
    }

    // 1.8 Login com credenciais válidas
    {
      const res = await request("/api/auth/login", {
        method: "POST",
        simulatedIp: "10.1.1.8",
        body: { email: testUserAEmail, password: testUserPassword },
      });
      assert(
        res.status === 200 &&
          typeof res.data?.token === "string" &&
          res.data?.user?.id === userAId &&
          res.data?.user?.password_hash === undefined,
        "TEST 1.8",
        "Login válido retorna HTTP 200, token JWT e dados corretos",
        `Status: ${res.status}`,
      );
    }

    // 1.9 Login com senha incorreta
    {
      const res = await request("/api/auth/login", {
        method: "POST",
        simulatedIp: "10.1.1.9",
        body: { email: testUserAEmail, password: "SenhaIncorreta999!" },
      });
      assert(
        res.status === 401 &&
          res.data?.error?.status === 401 &&
          res.data?.error?.message === "E-mail ou senha incorretos.",
        "TEST 1.9",
        "Login com senha incorreta deve retornar HTTP 401 com mensagem segura",
        `Status: ${res.status}`,
      );
    }

    // 1.10 Login com e-mail inexistente
    {
      const res = await request("/api/auth/login", {
        method: "POST",
        simulatedIp: "10.1.1.10",
        body: { email: `inexistente.${timestamp}@test.local`, password: "QualquerSenha123!" },
      });
      assert(
        res.status === 401 &&
          res.data?.error?.status === 401 &&
          res.data?.error?.message === "E-mail ou senha incorretos.",
        "TEST 1.10",
        "Login com e-mail inexistente deve retornar HTTP 401 com mensagem segura idêntica",
        `Status: ${res.status}`,
      );
    }

    // 1.11 Tentativa de login na conta legada sem senha
    {
      const res = await request("/api/auth/login", {
        method: "POST",
        simulatedIp: "10.1.1.11",
        body: { email: "legado@studenttracker.local", password: "QualquerSenha123!" },
      });
      assert(
        res.status === 401 && res.data?.error?.status === 401,
        "TEST 1.11",
        "Tentativa de login na conta legada desativada deve retornar HTTP 401",
        `Status: ${res.status}`,
      );
    }

    // 1.12 Consulta /api/auth/me autenticado
    {
      const res = await request("/api/auth/me", {
        headers: { Authorization: `Bearer ${tokenUserA}` },
      });
      assert(
        res.status === 200 && res.data?.user?.id === userAId && res.data?.user?.email === testUserAEmail.toLowerCase(),
        "TEST 1.12",
        "Consulta em /api/auth/me retorna os dados exatos do usuário autenticado",
        `Status: ${res.status}`,
      );
    }

    // 1.13 Login explícito do Usuário 3 (teste1@example.com)
    {
      const res3 = await request("/api/auth/login", {
        method: "POST",
        simulatedIp: "10.1.1.12",
        body: { email: "teste1@example.com", password: "SenhaTeste123!" },
      });

      tokenUser3 = res3.data?.token;
      user3Authenticated =
        res3.status === 200 &&
        typeof tokenUser3 === "string" &&
        tokenUser3.length > 20 &&
        res3.data?.user?.id === 3 &&
        res3.data?.user?.email === "teste1@example.com";

      assert(
        user3Authenticated,
        "TEST 1.13",
        "Login do Usuário 3 preexistente retorna HTTP 200, token JWT, ID 3 e e-mail esperado",
        `Status: ${res3.status}, user_id: ${res3.data?.user?.id}`,
      );
    }

    // 1.14 Login explícito do Usuário 4 (teste2@example.com)
    {
      const res4 = await request("/api/auth/login", {
        method: "POST",
        simulatedIp: "10.1.1.13",
        body: { email: "teste2@example.com", password: "SenhaTeste456!" },
      });

      tokenUser4 = res4.data?.token;
      user4Authenticated =
        res4.status === 200 &&
        typeof tokenUser4 === "string" &&
        tokenUser4.length > 20 &&
        res4.data?.user?.id === 4 &&
        res4.data?.user?.email === "teste2@example.com";

      assert(
        user4Authenticated,
        "TEST 1.14",
        "Login do Usuário 4 preexistente retorna HTTP 200, token JWT, ID 4 e e-mail esperado",
        `Status: ${res4.status}, user_id: ${res4.data?.user?.id}`,
      );
    }

    // ======================================================================
    // VERIFICAÇÃO OBRIGATÓRIA DE PARIDADE (API LOCAL vs BANCO NEON)
    // ======================================================================
    {
      console.log(
        `\n${colors.yellow}Executando verificação obrigatória de paridade entre API HTTP e PostgreSQL Neon...${colors.reset}`,
      );

      if (!user3Authenticated) {
        throw new Error(
          "FALHA DE PARIDADE: Autenticação do Usuário 3 falhou. Impossível realizar o teste canário de paridade API/Banco.",
        );
      }

      const apiStudentRes = await request("/api/students/12", {
        headers: { Authorization: `Bearer ${tokenUser3}` },
      });
      const dbStudentRes = await pool.query("SELECT id, user_id FROM students WHERE id = 12");

      const canaryApi = apiStudentRes.status === 200 && apiStudentRes.data?.id === 12;
      const canaryDb = dbStudentRes.rows.length === 1 && dbStudentRes.rows[0].user_id === 3;

      if (!canaryApi || !canaryDb) {
        console.error(
          `${colors.red}${colors.bold}[FALHA CRÍTICA DE PARIDADE] A API local e o script NÃO estão enxergando os mesmos registros!${colors.reset}`,
        );
        console.error(
          `${colors.red}API Status: ${apiStudentRes.status}, DB Encontrado: ${dbStudentRes.rows.length}${colors.reset}`,
        );
        throw new Error(
          "FALHA DE PARIDADE OBRIGATÓRIA: A API HTTP e o pool PostgreSQL divergem sobre os registros da base. Abortando imediatamente para prevenir corrupção de dados.",
        );
      }

      console.log(`  ${colors.green}Paridade API/Banco validada com sucesso.${colors.reset}\n`);
    }

    // ======================================================================
    // SUÍTE 2: PROTEÇÃO DE ROTAS CONTRA ACESSO NÃO AUTENTICADO
    // ======================================================================
    logSection("SUÍTE 2: PROTEÇÃO DE ROTAS SEM AUTENTICAÇÃO");

    const protectedEndpoints = [
      { method: "GET", path: "/api/auth/me", name: "GET /api/auth/me" },
      { method: "GET", path: "/api/students", name: "GET /api/students" },
      { method: "POST", path: "/api/students", name: "POST /api/students" },
      { method: "GET", path: "/api/students/12", name: "GET /api/students/:id" },
      { method: "PUT", path: "/api/students/12", name: "PUT /api/students/:id" },
      { method: "PATCH", path: "/api/students/12/status", name: "PATCH /api/students/:id/status" },
      { method: "GET", path: "/api/months", name: "GET /api/months" },
      { method: "POST", path: "/api/months/copy", name: "POST /api/months/copy" },
      { method: "DELETE", path: "/api/months/1", name: "DELETE /api/months/:id" },
      { method: "GET", path: "/api/months/1/records", name: "GET /api/months/:id/records" },
      { method: "POST", path: "/api/months/1/records", name: "POST /api/months/:id/records" },
      { method: "PUT", path: "/api/months/records/1", name: "PUT /api/months/records/:id" },
      { method: "PATCH", path: "/api/months/records/1/payment", name: "PATCH /api/months/records/:id/payment" },
      { method: "DELETE", path: "/api/months/records/1", name: "DELETE /api/months/records/:id" },
      { method: "POST", path: "/api/assistant/message", name: "POST /api/assistant/message" },
    ];

    let allBlockedNoToken = true;
    for (const endpoint of protectedEndpoints) {
      const res = await request(endpoint.path, { method: endpoint.method });
      if (res.status !== 401 || res.data?.error?.status !== 401) {
        allBlockedNoToken = false;
        console.log(`      ${colors.red}Falha em bloquear: ${endpoint.name} (Status: ${res.status})${colors.reset}`);
      }
    }
    assert(
      allBlockedNoToken,
      "TEST 2.1",
      "Todas as 15 rotas protegidas rejeitam requisições sem token com HTTP 401",
      allBlockedNoToken ? "15/15 rotas bloqueadas" : "Uma ou mais rotas permitiram acesso sem token",
    );

    // 2.2 Token malformado
    {
      const res = await request("/api/students", {
        headers: { Authorization: "Bearer token_completamente_invalido" },
      });
      assert(
        res.status === 401 && res.data?.error?.status === 401,
        "TEST 2.2",
        "Token malformado deve ser rejeitado com HTTP 401",
        `Status: ${res.status}`,
      );
    }

    // 2.3 Token assinado com segredo adulterado
    {
      const forgedToken = jwt.sign({}, "segredo_falso_com_mais_de_32_caracteres_12345", {
        algorithm: "HS256",
        expiresIn: "1h",
        issuer: "student-payment-tracker",
        audience: "student-payment-tracker-api",
        subject: "3",
      });
      const res = await request("/api/students", {
        headers: { Authorization: `Bearer ${forgedToken}` },
      });
      assert(
        res.status === 401 && res.data?.error?.status === 401,
        "TEST 2.3",
        "Token forjado com chave incorreta deve ser rejeitado com HTTP 401",
        `Status: ${res.status}`,
      );
    }

    // 2.4 Token com subject inexistente no banco
    {
      const secret = process.env.JWT_SECRET;
      const ghostToken = jwt.sign({}, secret, {
        algorithm: "HS256",
        expiresIn: "1h",
        issuer: "student-payment-tracker",
        audience: "student-payment-tracker-api",
        subject: "999999",
      });
      const res = await request("/api/students", {
        headers: { Authorization: `Bearer ${ghostToken}` },
      });
      assert(
        res.status === 401 && res.data?.error?.status === 401,
        "TEST 2.4",
        "Token com subject de usuário inexistente no banco deve ser rejeitado com HTTP 401",
        `Status: ${res.status}`,
      );
    }

    // ======================================================================
    // SUÍTE 3: ISOLAMENTO DE ALUNOS (IDOR / BOLA)
    // ======================================================================
    logSection("SUÍTE 3: ISOLAMENTO DE ALUNOS");

    // 3.1 Usuário 3 lista alunos e confirma especificamente seu aluno ID 12 (com validação segura de array)
    {
      if (!user3Authenticated) {
        assert(false, "TEST 3.1", "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/students", {
          headers: { Authorization: `Bearer ${tokenUser3}` },
        });

        const isArray = Array.isArray(res.data);
        const students = isArray ? res.data : [];
        const expectedStudentIds = preexistingSnapshot.students
          .filter((student) => student.user_id === 3)
          .map((student) => student.id)
          .sort((a, b) => a - b);
        const actualStudentIds = students.map((student) => student?.id).sort((a, b) => a - b);
        const hasExpectedFixture = expectedStudentIds.includes(12);
        const matchesTenantSnapshot =
          actualStudentIds.length === expectedStudentIds.length &&
          actualStudentIds.every((id, index) => id === expectedStudentIds[index]);

        assert(
          res.status === 200 && isArray && hasExpectedFixture && matchesTenantSnapshot,
          "TEST 3.1",
          "Usuário 3 lista somente os alunos preexistentes associados à sua conta, incluindo o aluno ID 12",
          `Status: ${res.status}, isArray: ${isArray}, Alunos retornados: ${isArray ? students.length : "N/A"}`,
        );
      }
    }

    // 3.2 Usuário 4 lista alunos e não visualiza aluno do Usuário 3
    {
      if (!user4Authenticated) {
        assert(false, "TEST 3.2", "Autenticação prévia do Usuário 4 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/students", {
          headers: { Authorization: `Bearer ${tokenUser4}` },
        });
        const isArray = Array.isArray(res.data);
        const students = isArray ? res.data : [];
        const expectedStudentIds = preexistingSnapshot.students
          .filter((student) => student.user_id === 4)
          .map((student) => student.id)
          .sort((a, b) => a - b);
        const actualStudentIds = students.map((student) => student?.id).sort((a, b) => a - b);
        const matchesTenantSnapshot =
          actualStudentIds.length === expectedStudentIds.length &&
          actualStudentIds.every((id, index) => id === expectedStudentIds[index]);
        assert(
          res.status === 200 && isArray && matchesTenantSnapshot,
          "TEST 3.2",
          "Usuário 4 lista somente os alunos preexistentes associados à sua conta",
          `Alunos retornados: ${isArray ? students.length : "N/A"}`,
        );
      }
    }

    // 3.3 Usuário 4 tenta ler diretamente aluno ID 12 do Usuário 3
    {
      if (!user4Authenticated) {
        assert(false, "TEST 3.3", "Autenticação prévia do Usuário 4 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/students/12", {
          headers: { Authorization: `Bearer ${tokenUser4}` },
        });
        assert(
          res.status === 404 && res.data?.error?.status === 404,
          "TEST 3.3",
          "Usuário 4 não consegue acessar aluno ID 12 do Usuário 3 (retorna HTTP 404)",
          `Status: ${res.status}`,
        );
      }
    }

    // 3.4 Usuário 4 tenta alterar aluno ID 12 do Usuário 3
    {
      if (!user4Authenticated) {
        assert(false, "TEST 3.4", "Autenticação prévia do Usuário 4 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/students/12", {
          method: "PUT",
          headers: { Authorization: `Bearer ${tokenUser4}` },
          body: { name: "Tentativa Invasao", guardian_name: null, guardian_email: null },
        });

        const checkDb = await pool.query("SELECT name FROM students WHERE id = 12");

        assert(
          res.status === 404 && res.data?.error?.status === 404 && checkDb.rows[0]?.name === "Aluno Teste Usuario 3",
          "TEST 3.4",
          "Usuário 4 não consegue alterar aluno ID 12 do Usuário 3 (retorna HTTP 404 e nome intacto no banco)",
          `Status: ${res.status}`,
        );
      }
    }

    // 3.5 Usuário 4 tenta inativar aluno ID 12 do Usuário 3
    {
      if (!user4Authenticated) {
        assert(false, "TEST 3.5", "Autenticação prévia do Usuário 4 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/students/12/status", {
          method: "PATCH",
          headers: { Authorization: `Bearer ${tokenUser4}` },
          body: { is_active: false },
        });

        const checkDb = await pool.query("SELECT is_active FROM students WHERE id = 12");

        assert(
          res.status === 404 && res.data?.error?.status === 404 && checkDb.rows[0]?.is_active === true,
          "TEST 3.5",
          "Usuário 4 não consegue alterar status do aluno ID 12 do Usuário 3 (retorna HTTP 404 e is_active intacto)",
          `Status: ${res.status}`,
        );
      }
    }

    // 3.6 Usuário 3 tenta ler aluno legado ID 1
    {
      if (!user3Authenticated) {
        assert(false, "TEST 3.6", "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/students/1", {
          headers: { Authorization: `Bearer ${tokenUser3}` },
        });
        assert(
          res.status === 404 && res.data?.error?.status === 404,
          "TEST 3.6",
          "Usuário 3 não consegue ler diretamente aluno legado ID 1 (retorna HTTP 404)",
          `Status: ${res.status}`,
        );
      }
    }

    // 3.7 Criação e isolamento cruzado com novos usuários A e B (com confirmação direta de user_id no banco)
    let createdStudentAId = null;
    {
      if (!userBCreatedSuccessfully || !tokenUserA || !tokenUserB || !userAId) {
        assert(
          false,
          "TEST 3.7",
          "Usuário A ou Usuário B não foram cadastrados com sucesso. Teste dependente abortado.",
        );
      } else {
        const studentName = `Audit Test Student A ${timestamp}`;

        const resCreate = await request("/api/students", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenUserA}` },
          body: {
            name: studentName,
            guardian_name: "Responsavel A",
            guardian_email: "resp.a@test.local",
            email: "aluno.a@test.local",
            student_document: "52998224725",
            guardian_document: "93541134780",
          },
        });

        createdStudentAId = resCreate.data?.id;

        if (!Number.isInteger(createdStudentAId) || createdStudentAId <= 0) {
          assert(false, "TEST 3.7", "Criação do aluno temporário do Usuário A falhou. Leitura cruzada abortada.");
        } else {
          createdStudentIds.push(createdStudentAId);

          // Confirma diretamente no PostgreSQL a associação e o e-mail do aluno
          const studentDb = await pool.query(
            `SELECT id, user_id, email, student_document, guardian_document
             FROM students
             WHERE id = $1`,
            [createdStudentAId],
          );

          const associatedWithUserA = studentDb.rows.length === 1 && studentDb.rows[0].user_id === userAId;

          const emailSavedCorrectly = studentDb.rows.length === 1 && studentDb.rows[0].email === "aluno.a@test.local";

          const documentsSavedCorrectly =
            studentDb.rows.length === 1 &&
            studentDb.rows[0].student_document === "52998224725" &&
            studentDb.rows[0].guardian_document === "93541134780";

          // Usuário A atualiza o e-mail do próprio aluno
          const resUpdate = await request(`/api/students/${createdStudentAId}`, {
            method: "PUT",
            headers: { Authorization: `Bearer ${tokenUserA}` },
            body: {
              name: studentName,
              guardian_name: "Responsavel A",
              guardian_email: "resp.a@test.local",
              email: "aluno.atualizado@test.local",
              student_document: "11144477735",
              guardian_document: "52998224725",
            },
          });

          const updatedStudentDb = await pool.query(
            `SELECT email, student_document, guardian_document
             FROM students
             WHERE id = $1`,
            [createdStudentAId],
          );

          const emailUpdatedCorrectly =
            resUpdate.status === 200 &&
            resUpdate.data?.email === "aluno.atualizado@test.local" &&
            updatedStudentDb.rows[0]?.email === "aluno.atualizado@test.local";

          const documentsUpdatedCorrectly =
            resUpdate.status === 200 &&
            updatedStudentDb.rows[0]?.student_document === "11144477735" &&
            updatedStudentDb.rows[0]?.guardian_document === "52998224725";

          // Usuário B tenta ler o aluno do Usuário A
          const resBRead = await request(`/api/students/${createdStudentAId}`, {
            headers: { Authorization: `Bearer ${tokenUserB}` },
          });

          const resBUpdate = await request(`/api/students/${createdStudentAId}`, {
            method: "PUT",
            headers: { Authorization: `Bearer ${tokenUserB}` },
            body: {
              name: studentName,
              student_document: "52998224725",
              guardian_document: "93541134780",
            },
          });

          const documentsAfterUnauthorizedAttempt = await pool.query(
            `SELECT student_document, guardian_document
             FROM students
             WHERE id = $1 AND user_id = $2`,
            [createdStudentAId, userAId],
          );

          const documentsRemainProtected =
            documentsAfterUnauthorizedAttempt.rows.length === 1 &&
            documentsAfterUnauthorizedAttempt.rows[0].student_document === "11144477735" &&
            documentsAfterUnauthorizedAttempt.rows[0].guardian_document === "52998224725";

          assert(
            resCreate.status === 201 &&
              associatedWithUserA &&
              emailSavedCorrectly &&
              documentsSavedCorrectly &&
              emailUpdatedCorrectly &&
              documentsUpdatedCorrectly &&
              resBRead.status === 404 &&
              resBUpdate.status === 404 &&
              documentsRemainProtected,
            "TEST 3.7",
            "Usuário A cria e atualiza aluno e documentos, enquanto Usuário B não consegue ler ou alterar os dados",
            `Create Status: ${resCreate.status}, DB user_id: ${studentDb.rows[0]?.user_id}, Documents saved: ${documentsSavedCorrectly}, Email updated: ${emailUpdatedCorrectly}, Documents updated: ${documentsUpdatedCorrectly}, Read B Status: ${resBRead.status}, Update B Status: ${resBUpdate.status}, Documents protected: ${documentsRemainProtected}`,
          );
        }
      }
    }

    // 3.8 Rejeição de campos não permitidos no cadastro de alunos (prevenção de injeção de user_id)
    {
      const res = await request("/api/students", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenUserA}` },
        body: { name: "Aluno Teste Invalido", user_id: 1, id: 999 },
      });
      assert(
        res.status === 400 && res.data?.error?.status === 400,
        "TEST 3.8",
        "Tentativa de injetar user_id no cadastro de alunos deve ser rejeitada com HTTP 400",
        `Status: ${res.status}`,
      );
    }

    // 3.9 Rejeição de e-mail inválido no cadastro de alunos
    {
      const res = await request("/api/students", {
        method: "POST",
        headers: { Authorization: `Bearer ${tokenUserA}` },
        body: {
          name: "Aluno Email Invalido",
          email: "email-invalido",
        },
      });

      assert(
        res.status === 400 && res.data?.error?.status === 400,
        "TEST 3.9",
        "Cadastro de aluno com e-mail inválido deve ser rejeitado com HTTP 400",
        `Status: ${res.status}`,
      );
    }

    // ======================================================================
    // SUÍTE 4: ISOLAMENTO DE MESES DE REFERÊNCIA E CÓPIA
    // ======================================================================
    logSection("SUÍTE 4: ISOLAMENTO DE MESES DE REFERÊNCIA E CÓPIA");

    // 4.1 A listagem usa contas temporárias: GET /api/months assegura o mês atual.
    {
      if (!userBCreatedSuccessfully || !tokenUserA || !tokenUserB || !userAId || !userBId) {
        assert(false, "TEST 4.1", "Contas temporárias A e B não foram criadas. Teste dependente abortado.");
      } else {
        const resA = await request("/api/months", {
          headers: { Authorization: `Bearer ${tokenUserA}` },
        });

        const resB = await request("/api/months", {
          headers: { Authorization: `Bearer ${tokenUserB}` },
        });

        const monthsA = Array.isArray(resA.data) ? resA.data : [];
        const monthsB = Array.isArray(resB.data) ? resB.data : [];

        const allMonthIds = [...new Set([...monthsA.map((month) => month.id), ...monthsB.map((month) => month.id)])];

        const ownershipResult =
          allMonthIds.length > 0
            ? await pool.query("SELECT id, user_id FROM reference_months WHERE id = ANY($1::int[])", [allMonthIds])
            : { rows: [] };

        const ownerByMonthId = new Map(ownershipResult.rows.map((month) => [month.id, month.user_id]));

        const ownershipA = monthsA.length > 0 && monthsA.every((month) => ownerByMonthId.get(month.id) === userAId);

        const ownershipB = monthsB.length > 0 && monthsB.every((month) => ownerByMonthId.get(month.id) === userBId);

        const noCrossTenantMonths =
          !monthsA.some((month) => ownerByMonthId.get(month.id) === userBId) &&
          !monthsB.some((month) => ownerByMonthId.get(month.id) === userAId);

        assert(
          resA.status === 200 &&
            resB.status === 200 &&
            Array.isArray(resA.data) &&
            Array.isArray(resB.data) &&
            ownershipA &&
            ownershipB &&
            noCrossTenantMonths,
          "TEST 4.1",
          "Contas temporárias A e B listam competências próprias sem acesso cruzado",
          `Status A: ${resA.status}, competências A: ${monthsA.length}; Status B: ${resB.status}, competências B: ${monthsB.length}`,
        );
      }
    }

    // 4.2 Tentativa do Usuário 3 de copiar mês pertencente à conta legada (ID 1)
    {
      if (!user3Authenticated) {
        assert(false, "TEST 4.2", "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/months/copy", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenUser3}` },
          body: { source_reference_id: 1, target_year: 2026, target_month: 12 },
        });
        assert(
          res.status === 404 && res.data?.error?.status === 404 && typeof res.data?.error?.message === "string",
          "TEST 4.2",
          "Usuário 3 não consegue copiar mês pertencente à conta legada (bloqueado com HTTP 404)",
          `Status: ${res.status}`,
        );
      }
    }

    // 4.3 Tentativa de cópia com ano de destino fora do limite permitido (< 2000 ou > 2100)
    // NOTA TÉCNICA: Em monthlyService.copyMonthRecords(), a validação sintática em memória de target_year
    // ocorre antes da busca e verificação de posse do mês no banco. Portanto, o erro retornado é HTTP 400.
    {
      if (!user3Authenticated) {
        assert(false, "TEST 4.3", "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/months/copy", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenUser3}` },
          body: { source_reference_id: 1, target_year: 2150, target_month: 5 },
        });
        assert(
          res.status === 400 &&
            res.data?.error?.status === 400 &&
            res.data?.error?.message === "O campo target_year deve ser um ano válido entre 2000 e 2100.",
          "TEST 4.3",
          "Tentativa de cópia com target_year fora de 2000-2100 retorna HTTP 400 (validação antes da checagem de tenant)",
          `Status: ${res.status}, Mensagem: "${res.data?.error?.message}"`,
        );
      }
    }

    // 4.4 Consulta de registros de mês legado (ID 1) pelo Usuário 3
    {
      if (!user3Authenticated) {
        assert(false, "TEST 4.4", "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/months/1/records", {
          headers: { Authorization: `Bearer ${tokenUser3}` },
        });
        assert(
          res.status === 404 && res.data?.error?.status === 404,
          "TEST 4.4",
          "Usuário 3 não consegue consultar registros do mês legado ID 1 (retorna HTTP 404)",
          `Status: ${res.status}`,
        );
      }
    }

    // 4.5 Consulta de registros de mês legado (ID 1) pelo Usuário 4
    {
      if (!user4Authenticated) {
        assert(false, "TEST 4.5", "Autenticação prévia do Usuário 4 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/months/1/records", {
          headers: { Authorization: `Bearer ${tokenUser4}` },
        });
        assert(
          res.status === 404 && res.data?.error?.status === 404,
          "TEST 4.5",
          "Usuário 4 não consegue consultar registros do mês legado ID 1 (retorna HTTP 404)",
          `Status: ${res.status}`,
        );
      }
    }

    // 4.6 Tentativa de exclusão de mês legado (ID 1) pelo Usuário 3
    {
      if (!user3Authenticated) {
        assert(false, "TEST 4.6", "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/months/1", {
          method: "DELETE",
          headers: { Authorization: `Bearer ${tokenUser3}` },
        });
        assert(
          res.status === 404 && res.data?.error?.status === 404,
          "TEST 4.6",
          "Usuário 3 não consegue excluir mês legado ID 1 (retorna HTTP 404)",
          `Status: ${res.status}`,
        );
      }
    }

    // ======================================================================
    // SUÍTE 5: ISOLAMENTO DE MENSALIDADES (MONTHLY RECORDS)
    // ======================================================================
    logSection("SUÍTE 5: ISOLAMENTO DE MENSALIDADES");

    // 5.1 Usuário 3 tenta criar mensalidade em mês legado ID 1
    {
      if (!user3Authenticated) {
        assert(false, "TEST 5.1", "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/months/1/records", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenUser3}` },
          body: { student_id: 12, student_name: "Aluno Teste Usuario 3", amount: "150.00", due_date: "2026-05-10" },
        });
        assert(
          res.status === 404 && res.data?.error?.status === 404,
          "TEST 5.1",
          "Usuário 3 não consegue criar mensalidade em mês legado ID 1 (retorna HTTP 404)",
          `Status: ${res.status}`,
        );
      }
    }

    // 5.2 Isolamento entre mensalidades e alunos em contas temporárias A e B.
    {
      if (!userBCreatedSuccessfully || !tokenUserA || !tokenUserB || !createdStudentAId) {
        assert(false, "TEST 5.2", "Aluno A ou contas temporárias A/B ausentes. Teste dependente abortado.");
      } else {
        const monthResponse = await request("/api/months", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenUserB}` },
          body: { year: 2038, month: 12 },
        });
        const tempMonthUserBId = monthResponse.data?.id;
        const monthDb = Number.isSafeInteger(tempMonthUserBId)
          ? await pool.query("SELECT id, user_id FROM reference_months WHERE id = $1", [tempMonthUserBId])
          : { rows: [] };
        const monthCreated =
          monthResponse.status === 201 && monthDb.rows.length === 1 && monthDb.rows[0].user_id === userBId;

        if (!monthCreated || !createdStudentAId) {
          assert(
            false,
            "TEST 5.2",
            "Não foi possível preparar competência de B e aluno temporários de A",
            `Status: ${monthResponse.status}, competência: ${tempMonthUserBId}`,
          );
        } else {
          const res = await request(`/api/months/${tempMonthUserBId}/records`, {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenUserB}` },
            body: {
              student_id: createdStudentAId,
              student_name: `Audit Test Student A ${timestamp}`,
              amount: "200.00",
              due_date: "2038-12-10",
            },
          });

          const recordsInMonth = await pool.query(
            "SELECT COUNT(*) AS total FROM monthly_records WHERE reference_month_id = $1",
            [tempMonthUserBId],
          );
          const zeroRecordsPersisted = Number(recordsInMonth.rows[0].total) === 0;

          assert(
            res.status === 404 && res.data?.error?.status === 404 && zeroRecordsPersisted,
            "TEST 5.2",
            "Usuário B é impedido de vincular aluno de A em competência própria (HTTP 404 e 0 registros no banco)",
            `Status: ${res.status}, Registros no mês: ${recordsInMonth.rows[0].total}`,
          );
        }
      }
    }

    // 5.3 Usuário 3 tenta alterar registro mensal legado ID 1
    {
      if (!user3Authenticated) {
        assert(false, "TEST 5.3", "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/months/records/1", {
          method: "PUT",
          headers: { Authorization: `Bearer ${tokenUser3}` },
          body: { amount: "999.00", due_date: "2026-05-15" },
        });
        assert(
          res.status === 404 && res.data?.error?.status === 404,
          "TEST 5.3",
          "Usuário 3 não consegue alterar registro mensal legado ID 1 (retorna HTTP 404)",
          `Status: ${res.status}`,
        );
      }
    }

    // 5.4 Usuário 3 tenta alterar status de pagamento de registro mensal legado ID 1
    {
      if (!user3Authenticated) {
        assert(false, "TEST 5.4", "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/months/records/1/payment", {
          method: "PATCH",
          headers: { Authorization: `Bearer ${tokenUser3}` },
          body: { is_paid: true },
        });
        assert(
          res.status === 404 && res.data?.error?.status === 404,
          "TEST 5.4",
          "Usuário 3 não consegue alterar pagamento de mensalidade legada ID 1 (retorna HTTP 404)",
          `Status: ${res.status}`,
        );
      }
    }

    // 5.5 Usuário 3 tenta excluir registro mensal legado ID 1
    {
      if (!user3Authenticated) {
        assert(false, "TEST 5.5", "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.");
      } else {
        const res = await request("/api/months/records/1", {
          method: "DELETE",
          headers: { Authorization: `Bearer ${tokenUser3}` },
        });
        assert(
          res.status === 404 && res.data?.error?.status === 404,
          "TEST 5.5",
          "Usuário 3 não consegue excluir registro mensal legado ID 1 (retorna HTTP 404)",
          `Status: ${res.status}`,
        );
      }
    }

    // 5.6 Usuário 4 tenta atualizar ou excluir registro mensal legado ID 1
    {
      if (!user4Authenticated) {
        assert(false, "TEST 5.6", "Autenticação prévia do Usuário 4 falhou. Teste dependente abortado.");
      } else {
        const resPut = await request("/api/months/records/1", {
          method: "PUT",
          headers: { Authorization: `Bearer ${tokenUser4}` },
          body: { amount: "500.00", due_date: "2026-05-20" },
        });
        const resDel = await request("/api/months/records/1", {
          method: "DELETE",
          headers: { Authorization: `Bearer ${tokenUser4}` },
        });
        assert(
          resPut.status === 404 && resDel.status === 404,
          "TEST 5.6",
          "Usuário 4 não consegue atualizar nem excluir registro mensal legado ID 1 (retorna HTTP 404)",
          `PUT: ${resPut.status}, DELETE: ${resDel.status}`,
        );
      }
    }

    // 5.7 Validação aprofundada das FKs compostas no catálogo do PostgreSQL
    {
      const queryFkDetails = `
        SELECT
          conname,
          conrelid::regclass::text AS source_table,
          confrelid::regclass::text AS target_table,
          convalidated,
          (
            SELECT array_agg(attname::text ORDER BY array_position(c.conkey, a.attnum))
            FROM pg_attribute a
            WHERE a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
          ) AS source_columns,
          (
            SELECT array_agg(attname::text ORDER BY array_position(c.confkey, a.attnum))
            FROM pg_attribute a
            WHERE a.attrelid = c.confrelid AND a.attnum = ANY(c.confkey)
          ) AS target_columns
        FROM pg_constraint c
        WHERE conname IN ('fk_monthly_reference_composed', 'fk_monthly_student_composed')
      `;

      const { rows } = await pool.query(queryFkDetails);

      const refFk = rows.find((r) => r.conname === "fk_monthly_reference_composed");
      const studentFk = rows.find((r) => r.conname === "fk_monthly_student_composed");

      const arraysEqual = (a, b) =>
        Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);

      const refFkValid =
        refFk &&
        refFk.source_table.includes("monthly_records") &&
        refFk.target_table.includes("reference_months") &&
        arraysEqual(refFk.source_columns, ["reference_month_id", "user_id"]) &&
        arraysEqual(refFk.target_columns, ["id", "user_id"]) &&
        refFk.convalidated === true;

      const studentFkValid =
        studentFk &&
        studentFk.source_table.includes("monthly_records") &&
        studentFk.target_table.includes("students") &&
        arraysEqual(studentFk.source_columns, ["student_id", "user_id"]) &&
        arraysEqual(studentFk.target_columns, ["id", "user_id"]) &&
        studentFk.convalidated === true;

      assert(
        refFkValid && studentFkValid,
        "TEST 5.7",
        "Integridade Relacional: FKs compostas de meses e alunos devidamente configuradas e validadas no PostgreSQL",
        `Ref FK válida: ${Boolean(refFkValid)}, Student FK válida: ${Boolean(studentFkValid)}`,
      );
    }

    // ======================================================================
    // SUÍTE 6: ISOLAMENTO DO ASSISTENTE GEMINI (CONVERSAS E FERRAMENTAS)
    // ======================================================================
    logSection("SUÍTE 6: ISOLAMENTO DO ASSISTENTE GEMINI");

    // ----------------------------------------------------------------------
    // 6.A: TESTES QUE DEPENDEM DE API EXTERNA (GEMINI)
    // ----------------------------------------------------------------------
    if (!skipGeminiIntegration) {
      let conversationIdU3 = null;
      {
        if (!user3Authenticated || !user4Authenticated) {
          assert(
            false,
            "TEST 6.1 [API EXTERNA GEMINI]",
            "Autenticação prévia dos Usuários 3 e 4 falhou. Teste dependente abortado.",
          );
        } else {
          // Usuário 3 inicia conversa com o assistente (aciona API externa Gemini)
          const resMsgU3 = await request("/api/assistant/message", {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenUser3}` },
            body: { message: "Olá assistente" },
            timeoutMs: 30000,
          });

          conversationIdU3 = resMsgU3.data?.conversationId;

          if (conversationIdU3) {
            // Usuário 4 tenta injetar o conversationId pertencente ao Usuário 3
            const resMsgU4 = await request("/api/assistant/message", {
              method: "POST",
              headers: { Authorization: `Bearer ${tokenUser4}` },
              body: { conversationId: conversationIdU3, message: "Tentativa de espionagem" },
              timeoutMs: 30000,
            });

            assert(
              resMsgU4.status === 404 &&
                resMsgU4.data?.error?.status === 404 &&
                resMsgU4.data?.error?.message === "Conversa não encontrada ou expirada. Inicie uma nova conversa.",
              "TEST 6.1 [API EXTERNA GEMINI]",
              "Inicia conversa via Gemini para Usuário 3 e bloqueia hijacking pelo Usuário 4 com HTTP 404",
              `Status: ${resMsgU4.status}`,
            );
          } else {
            assert(
              false,
              "TEST 6.1 [API EXTERNA GEMINI]",
              "Não foi possível obter conversationId para o Usuário 3",
              JSON.stringify(resMsgU3.data),
            );
          }
        }
      }

      {
        if (!user3Authenticated) {
          assert(
            false,
            "TEST 6.2 [API EXTERNA GEMINI]",
            "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.",
          );
        } else {
          const resU3 = await request("/api/assistant/message", {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenUser3}` },
            body: {
              message: "Quantos alunos estão cadastrados na minha conta?",
            },
            timeoutMs: 30000,
          });

          const textU3 = resU3.data?.response || "";

          const expectedStudentCount = preexistingSnapshot.students.filter(
            (student) => Number(student.user_id) === 3,
          ).length;

          const mentionsExpectedStudentCount = mentionsStudentCount(textU3, expectedStudentCount);

          assert(
            resU3.status === 200 && textU3.trim().length > 0 && mentionsExpectedStudentCount,
            "TEST 6.2 [API EXTERNA GEMINI]",
            `Gemini informa ${expectedStudentCount} aluno(s) cadastrado(s) para o Usuário 3 conforme snapshot inicial`,
            `Status: ${resU3.status}. Resposta: "${textU3.slice(0, 200)}"`,
          );
        }
      }

      {
        if (!user4Authenticated) {
          assert(
            false,
            "TEST 6.3 [API EXTERNA GEMINI]",
            "Autenticação prévia do Usuário 4 falhou. Teste dependente abortado.",
          );
        } else {
          const resU4 = await request("/api/assistant/message", {
            method: "POST",
            headers: { Authorization: `Bearer ${tokenUser4}` },
            body: {
              message: "Quantos alunos estão cadastrados na minha conta?",
            },
            timeoutMs: 30000,
          });

          const textU4 = resU4.data?.response || "";

          const normalizedTextU4 = textU4
            .normalize("NFD")
            .replace(/[\u0300-\u036f]/g, "")
            .replace(/[*_`~]/g, "")
            .toLowerCase();

          const mentionsZeroStudents =
            /\b(?:zero|0)\s+(?:alunos?|estudantes?)\b/.test(normalizedTextU4) ||
            /\bnenhum(?:a)?\s+(?:alunos?|estudantes?)\b/.test(normalizedTextU4) ||
            /\bnao\s+(?:ha|existe|existem|possui|tem)\s+(?:nenhum(?:a)?\s+)?(?:alunos?|estudantes?)\b/.test(
              normalizedTextU4,
            ) ||
            /\b(?:sem|nao possui|nao tem)\s+(?:nenhum(?:a)?\s+)?(?:alunos?|estudantes?)\b/.test(normalizedTextU4);

          assert(
            resU4.status === 200 && textU4.trim().length > 0 && mentionsZeroStudents,
            "TEST 6.3 [API EXTERNA GEMINI]",
            "Gemini informa que não existem alunos cadastrados para o Usuário 4",
            `Status: ${resU4.status}. Resposta: "${textU4.slice(0, 200)}"`,
          );
        }
      }
    } else {
      skippedCount += 3;

      console.log(
        `  ${colors.yellow}[SKIP]${colors.reset} TESTES 6.1, 6.2 e 6.3: chamadas externas ao Gemini desativadas por SKIP_GEMINI_INTEGRATION.`,
      );
    }

    // ----------------------------------------------------------------------
    // 6.B: TESTES QUE EXECUTAM FERRAMENTAS SQL DIRETAMENTE (SEM CHAMADA EXTERNA)
    // ----------------------------------------------------------------------
    {
      const countU3 = await executeStudentTool("getStudentCount", 3);
      const countU4 = await executeStudentTool("getStudentCount", 4);
      const expectedCountU3 = preexistingSnapshot.students.filter((student) => student.user_id === 3).length;
      const expectedCountU4 = preexistingSnapshot.students.filter((student) => student.user_id === 4).length;

      assert(
        countU3?.totalStudents === expectedCountU3 && countU4?.totalStudents === expectedCountU4,
        "TEST 6.4 [FERRAMENTA SQL DIRETA]",
        `Ferramenta getStudentCount corresponde ao snapshot inicial por tenant (U3: ${expectedCountU3}, U4: ${expectedCountU4})`,
        `U3: ${countU3?.totalStudents}, U4: ${countU4?.totalStudents}`,
      );
    }

    {
      const summaryU3 = await executePaymentTool("getMonthlyFinancialSummary", { year: 2026, month: 5 }, 3);
      assert(
        summaryU3?.found === false,
        "TEST 6.5 [FERRAMENTA SQL DIRETA]",
        "Ferramenta getMonthlyFinancialSummary retorna found: false para mês inexistente no tenant",
        `found: ${summaryU3?.found}`,
      );
    }

    {
      const paymentsU3 = await executePaymentTool(
        "getMonthlyPaymentsByStatus",
        { year: 2026, month: 5, status: "Todos" },
        3,
      );
      assert(
        paymentsU3?.found === false && paymentsU3?.records?.length === 0,
        "TEST 6.6 [FERRAMENTA SQL DIRETA]",
        "Ferramenta getMonthlyPaymentsByStatus retorna found: false e 0 registros para mês inexistente no tenant",
        `found: ${paymentsU3?.found}`,
      );
    }

    // ----------------------------------------------------------------------
    // 6.C: TESTES QUE VERIFICAM SOMENTE VALIDAÇÕES LOCAIS (SEM CHAMADA EXTERNA)
    // ----------------------------------------------------------------------
    {
      if (!user3Authenticated) {
        assert(
          false,
          "TEST 6.7 [VALIDAÇÃO LOCAL]",
          "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.",
        );
      } else {
        const res = await request("/api/assistant/message", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenUser3}` },
          body: { message: "   " },
        });
        assert(
          res.status === 400 && res.data?.error?.status === 400,
          "TEST 6.7 [VALIDAÇÃO LOCAL]",
          "Mensagem vazia no assistente deve retornar HTTP 400",
          `Status: ${res.status}`,
        );
      }
    }

    {
      if (!user3Authenticated) {
        assert(
          false,
          "TEST 6.8 [VALIDAÇÃO LOCAL]",
          "Autenticação prévia do Usuário 3 falhou. Teste dependente abortado.",
        );
      } else {
        const longMsg = "A".repeat(4001);
        const res = await request("/api/assistant/message", {
          method: "POST",
          headers: { Authorization: `Bearer ${tokenUser3}` },
          body: { message: longMsg },
        });
        assert(
          res.status === 400 && res.data?.error?.status === 400,
          "TEST 6.8 [VALIDAÇÃO LOCAL]",
          "Mensagem > 4000 caracteres no assistente deve retornar HTTP 400",
          `Status: ${res.status}`,
        );
      }
    }

    // ======================================================================
    // SUÍTE 7: RATE LIMITING E VALIDAÇÕES DE ENTRADA
    // ======================================================================
    logSection("SUÍTE 7: RATE LIMITING E VALIDAÇÕES DE ENTRADA");

    // 7.1 Rate limiting na autenticação: 10 primeiras requisições retornam estritamente HTTP 401 e a 11ª HTTP 429
    {
      const rateLimitIp = `198.51.100.${Math.floor(Math.random() * 200) + 10}`;
      let first10All401 = true;
      let unexpectedStatusDetail = "";
      let request11Blocked429 = false;

      for (let i = 1; i <= 10; i++) {
        const res = await request("/api/auth/login", {
          method: "POST",
          headers: { "X-Forwarded-For": rateLimitIp },
          body: { email: "email_qualquer@test.local", password: "SenhaIncorreta123!" },
        });

        if (res.status !== 401) {
          first10All401 = false;
          unexpectedStatusDetail = `Requisição ${i} retornou status ${res.status} (esperado 401)`;
          break;
        }
      }

      if (first10All401) {
        const res11 = await request("/api/auth/login", {
          method: "POST",
          headers: { "X-Forwarded-For": rateLimitIp },
          body: { email: "email_qualquer@test.local", password: "SenhaIncorreta123!" },
        });

        request11Blocked429 = res11.status === 429 && res11.data?.error?.status === 429;
      }

      assert(
        first10All401 && request11Blocked429,
        "TEST 7.1",
        "Rate limiting de autenticação ativo: as primeiras 10 requisições retornam HTTP 401 e a 11ª é bloqueada com HTTP 429",
        `Primeiras 10 retornaram 401: ${first10All401}${unexpectedStatusDetail ? ` (${unexpectedStatusDetail})` : ""}, 11ª retornou 429: ${request11Blocked429}`,
      );
    }

    // ======================================================================
    // SUÍTE 8: INTEGRIDADE DE DADOS EXISTENTES E LIMPEZA
    // ======================================================================
    logSection("SUÍTE 8: INTEGRIDADE DE DADOS EXISTENTES E LIMPEZA");

    // 8.1 Verificação da integridade comprovando que dados preexistentes permaneceram intactos

    // 8.1 Integridade estrita dos dados preexistentes
    {
      const finalSnapshot = await capturePreexistingSnapshot();

      const initialUserMap = new Map(preexistingSnapshot.users.map((u) => [Number(u.id), u]));
      const initialStudentMap = new Map(preexistingSnapshot.students.map((s) => [Number(s.id), s]));
      const initialMonthMap = new Map(preexistingSnapshot.months.map((m) => [Number(m.id), m]));
      const initialRecordMap = new Map(preexistingSnapshot.records.map((r) => [Number(r.id), r]));

      const finalUserMap = new Map(finalSnapshot.users.map((u) => [Number(u.id), u]));
      const finalStudentMap = new Map(finalSnapshot.students.map((s) => [Number(s.id), s]));
      const finalMonthMap = new Map(finalSnapshot.months.map((m) => [Number(m.id), m]));
      const finalRecordMap = new Map(finalSnapshot.records.map((r) => [Number(r.id), r]));

      // IDs dos usuários que já existiam antes da execução.
      const preexistingUserIds = new Set(preexistingSnapshot.users.map((u) => Number(u.id)));

      const preexistingStudentIds = new Set(preexistingSnapshot.students.map((student) => Number(student.id)));

      const preexistingMonthIds = new Set(preexistingSnapshot.months.map((month) => Number(month.id)));

      // 1. Todos os registros originais devem permanecer idênticos.
      const usersIntact = preexistingSnapshot.users.every((initial) => {
        const current = finalUserMap.get(Number(initial.id));
        return current && JSON.stringify(initial) === JSON.stringify(current);
      });

      const studentsIntact = preexistingSnapshot.students.every((initial) => {
        const current = finalStudentMap.get(Number(initial.id));
        return current && JSON.stringify(initial) === JSON.stringify(current);
      });

      const monthsIntact = preexistingSnapshot.months.every((initial) => {
        const current = finalMonthMap.get(Number(initial.id));
        return current && JSON.stringify(initial) === JSON.stringify(current);
      });

      const recordsIntact = preexistingSnapshot.records.every((initial) => {
        const current = finalRecordMap.get(Number(initial.id));
        return current && JSON.stringify(initial) === JSON.stringify(current);
      });

      // 2. Nenhum registro original pode ter desaparecido.
      const noPreexistingUsersDeleted =
        preexistingSnapshot.users.length === finalSnapshot.users.filter((u) => initialUserMap.has(Number(u.id))).length;

      const noPreexistingStudentsDeleted =
        preexistingSnapshot.students.length ===
        finalSnapshot.students.filter((s) => initialStudentMap.has(Number(s.id))).length;

      const noPreexistingMonthsDeleted =
        preexistingSnapshot.months.length ===
        finalSnapshot.months.filter((m) => initialMonthMap.has(Number(m.id))).length;

      const noPreexistingRecordsDeleted =
        preexistingSnapshot.records.length ===
        finalSnapshot.records.filter((r) => initialRecordMap.has(Number(r.id))).length;

      // 3. Nenhum registro novo pode ter sido associado a um usuário preexistente.
      const newStudentsForPreexistingUsers = finalSnapshot.students.filter(
        (student) => preexistingUserIds.has(Number(student.user_id)) && !initialStudentMap.has(Number(student.id)),
      );

      const newMonthsForPreexistingUsers = finalSnapshot.months.filter(
        (month) => preexistingUserIds.has(Number(month.user_id)) && !initialMonthMap.has(Number(month.id)),
      );

      const newRecordsForPreexistingUsers = finalSnapshot.records.filter((record) => {
        const isNewRecord = !initialRecordMap.has(Number(record.id));

        const belongsToPreexistingUser = preexistingUserIds.has(Number(record.user_id));

        const referencesPreexistingStudent = preexistingStudentIds.has(Number(record.student_id));

        const referencesPreexistingMonth = preexistingMonthIds.has(Number(record.reference_month_id));

        return isNewRecord && (belongsToPreexistingUser || referencesPreexistingStudent || referencesPreexistingMonth);
      });

      const noNewStudentsForPreexistingUsers = newStudentsForPreexistingUsers.length === 0;

      const noNewMonthsForPreexistingUsers = newMonthsForPreexistingUsers.length === 0;

      const noNewRecordsForPreexistingUsers = newRecordsForPreexistingUsers.length === 0;

      const allPreexistingDataIntact =
        usersIntact &&
        studentsIntact &&
        monthsIntact &&
        recordsIntact &&
        noPreexistingUsersDeleted &&
        noPreexistingStudentsDeleted &&
        noPreexistingMonthsDeleted &&
        noPreexistingRecordsDeleted &&
        noNewStudentsForPreexistingUsers &&
        noNewMonthsForPreexistingUsers &&
        noNewRecordsForPreexistingUsers;

      assert(
        allPreexistingDataIntact,
        "TEST 8.1",
        "Integridade estrita: dados preexistentes permaneceram intactos e nenhum registro novo foi associado às contas originais",
        [
          `Users intact: ${usersIntact}`,
          `Students intact: ${studentsIntact}`,
          `Months intact: ${monthsIntact}`,
          `Records intact: ${recordsIntact}`,
          `No new students: ${noNewStudentsForPreexistingUsers} (${newStudentsForPreexistingUsers.length})`,
          `No new months: ${noNewMonthsForPreexistingUsers} (${newMonthsForPreexistingUsers.length})`,
          `No new records: ${noNewRecordsForPreexistingUsers} (${newRecordsForPreexistingUsers.length})`,
        ].join(" | "),
      );
    }
  } catch (err) {
    executionError = err;
    console.error(`\n${colors.red}${colors.bold}[ERRO CRÍTICO NA EXECUÇÃO] ${err.message}${colors.reset}`);
  } finally {
    // A limpeza de recursos e encerramento do pool SEMPRE são executados
    await runSafeCleanup([testUserAEmail, testUserBEmail]);
  }

  // ======================================================================
  // RESUMO FINAL DA EXECUÇÃO
  // ======================================================================
  logSection("RESUMO FINAL DA EXECUÇÃO");

  console.log(`  Total de testes considerados: ${passedCount + failedCount + skippedCount}`);
  console.log(`  ${colors.green}Testes aprovados:${colors.reset} ${passedCount}`);
  console.log(`  ${colors.red}Testes reprovados:${colors.reset} ${failedCount}`);
  console.log(`  ${colors.yellow}Testes ignorados:${colors.reset} ${skippedCount}`);

  if (executionError) {
    console.log(`\n${colors.red}${colors.bold}FALHA CRÍTICA PRELIMINAR:${colors.reset}`);
    console.log(`  - ${colors.red}${executionError.message}${colors.reset}`);
    process.exit(1);
  }

  if (failures.length > 0) {
    console.log(`\n${colors.red}${colors.bold}FALHAS DETECTADAS:${colors.reset}`);
    for (const f of failures) {
      console.log(`  - ${colors.red}${f}${colors.reset}`);
    }
    process.exit(1);
  } else {
    console.log(
      `\n${colors.green}${colors.bold}TODOS OS TESTES DE INTEGRAÇÃO FORAM EXECUTADOS COM SUCESSO!${colors.reset}\n`,
    );
    process.exit(0);
  }
}

runAuditSuite().catch((err) => {
  console.error("Erro no processo de testes:", err);
  process.exit(1);
});
