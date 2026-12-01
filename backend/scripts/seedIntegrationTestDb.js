import bcrypt from "bcryptjs";
import pool from "../src/config/database.js";

const EXPECTED_DATABASE = "student_payment_tracker_test";
const SALT_ROUNDS = 12;

async function seedIntegrationTestDb() {
  const client = await pool.connect();

  try {
    const databaseResult = await client.query("SELECT current_database() AS database_name");

    const databaseName = databaseResult.rows[0].database_name;

    if (databaseName !== EXPECTED_DATABASE) {
      throw new Error(`Execução bloqueada. Banco atual: "${databaseName}". Banco permitido: "${EXPECTED_DATABASE}".`);
    }

    const countsResult = await client.query(`
      SELECT
        (SELECT COUNT(*) FROM public.users) AS users,
        (SELECT COUNT(*) FROM public.students) AS students,
        (SELECT COUNT(*) FROM public.reference_months) AS reference_months,
        (SELECT COUNT(*) FROM public.monthly_records) AS monthly_records
    `);

    const counts = countsResult.rows[0];

    if (
      Number(counts.users) !== 1 ||
      Number(counts.students) !== 0 ||
      Number(counts.reference_months) !== 0 ||
      Number(counts.monthly_records) !== 0
    ) {
      throw new Error(`O banco não está no estado inicial esperado. Contagens: ${JSON.stringify(counts)}`);
    }

    const legacyUser = await client.query("SELECT id FROM public.users WHERE id = 1");

    if (legacyUser.rows.length !== 1) {
      throw new Error("A conta legada de ID 1 não foi encontrada.");
    }

    const passwordHashUser3 = await bcrypt.hash("SenhaTeste123!", SALT_ROUNDS);

    const passwordHashUser4 = await bcrypt.hash("SenhaTeste456!", SALT_ROUNDS);

    await client.query("BEGIN");

    await client.query(
      `
        INSERT INTO public.users (
          id,
          name,
          email,
          password_hash,
          google_id,
          is_demo
        )
        OVERRIDING SYSTEM VALUE
        VALUES
          (3, $1, $2, $3, NULL, FALSE),
          (4, $4, $5, $6, NULL, FALSE)
      `,
      [
        "Usuário Teste 3",
        "teste1@example.com",
        passwordHashUser3,
        "Usuário Teste 4",
        "teste2@example.com",
        passwordHashUser4,
      ],
    );

    const legacyStudents = Array.from({ length: 10 }, (_, index) => [index + 1, `Aluno Legado ${index + 1}`]);

    for (const [id, name] of legacyStudents) {
      await client.query(
        `
          INSERT INTO public.students (
            id,
            name,
            guardian_name,
            guardian_email,
            email,
            is_active,
            user_id
          )
          OVERRIDING SYSTEM VALUE
          VALUES ($1, $2, NULL, NULL, NULL, TRUE, 1)
        `,
        [id, name],
      );
    }

    await client.query(
      `
        INSERT INTO public.students (
          id,
          name,
          guardian_name,
          guardian_email,
          email,
          is_active,
          user_id
        )
        OVERRIDING SYSTEM VALUE
        VALUES (
          12,
          'Aluno Teste Usuario 3',
          'Responsável Teste',
          'responsavel3@test.local',
          NULL,
          TRUE,
          3
        )
      `,
    );

    await client.query(
      `
        INSERT INTO public.reference_months (
          id,
          year,
          month,
          user_id
        )
        OVERRIDING SYSTEM VALUE
        VALUES (1, 2026, 5, 1)
      `,
    );

    await client.query(
      `
        INSERT INTO public.monthly_records (
          id,
          student_id,
          reference_month_id,
          student_name,
          amount,
          due_date,
          is_paid,
          user_id
        )
        OVERRIDING SYSTEM VALUE
        VALUES (
          1,
          1,
          1,
          'Aluno Legado 1',
          100.00,
          '2026-05-20',
          FALSE,
          1
        )
      `,
    );

    await client.query(`
      SELECT setval(
        pg_get_serial_sequence('public.users', 'id'),
        (SELECT MAX(id) FROM public.users),
        TRUE
      )
    `);

    await client.query(`
      SELECT setval(
        pg_get_serial_sequence('public.students', 'id'),
        (SELECT MAX(id) FROM public.students),
        TRUE
      )
    `);

    await client.query(`
      SELECT setval(
        pg_get_serial_sequence('public.reference_months', 'id'),
        (SELECT MAX(id) FROM public.reference_months),
        TRUE
      )
    `);

    await client.query(`
      SELECT setval(
        pg_get_serial_sequence('public.monthly_records', 'id'),
        (SELECT MAX(id) FROM public.monthly_records),
        TRUE
      )
    `);

    await client.query("COMMIT");

    console.log("Banco de integração preparado com sucesso.");
    console.log("Banco:", databaseName);
    console.log("Usuários criados: IDs 3 e 4.");
    console.log("Alunos criados: IDs 1 a 10 e 12.");
    console.log("Competência legada criada: ID 1.");
    console.log("Registro de mensalidade legado criado: ID 1.");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

seedIntegrationTestDb().catch((error) => {
  console.error("Falha ao preparar o banco de integração:");
  console.error(error);
  process.exitCode = 1;
});
