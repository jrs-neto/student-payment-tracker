import assert from "node:assert/strict";
import test from "node:test";
import { studentModel } from "../../src/models/studentModel.js";
import { studentService } from "../../src/services/studentService.js";

const input = { name: "Ana", guardian_name: "Mãe", guardian_email: null, email: null };

async function withModel(method, replacement, run) {
  const original = studentModel[method];
  studentModel[method] = replacement;
  try {
    await run();
  } finally {
    studentModel[method] = original;
  }
}

test("cria aluno com CPF e CNPJ normalizados e independentes", async () => {
  await withModel(
    "create",
    async (student, userId) => ({ ...student, user_id: userId }),
    async () => {
      const result = await studentService.createStudent(
        {
          ...input,
          student_document: "529.982.247-25",
          guardian_document: "11.222.333/0001-81",
        },
        7,
      );
      assert.equal(result.student_document, "52998224725");
      assert.equal(result.guardian_document, "11222333000181");
      assert.equal(result.user_id, 7);
    },
  );
});

test("documentos são opcionais e inválidos são rejeitados", async () => {
  await withModel(
    "create",
    async (student) => student,
    async () => {
      const result = await studentService.createStudent(input, 7);
      assert.equal(result.student_document, null);
      assert.equal(result.guardian_document, null);
      for (const document of ["111.111.111-11", "529.982.247-24", "11.222.333/0001-80", "abc52998224725"]) {
        await assert.rejects(
          studentService.createStudent({ ...input, student_document: document }, 7),
          (error) => error.status === 400,
        );
      }
    },
  );
});

test("atualiza/limpa cada documento independentemente e mantém valores omitidos", async () => {
  await withModel(
    "update",
    async (_id, student, userId) => ({ ...student, user_id: userId }),
    async () => {
      const result = await studentService.updateStudent(
        12,
        {
          ...input,
          student_document: "",
          guardian_document: "529.982.247-25",
        },
        7,
      );
      assert.equal(result.student_document, null);
      assert.equal(result.guardian_document, "52998224725");
      const omitted = await studentService.updateStudent(12, input, 7);
      assert.equal(omitted.student_document, undefined);
      assert.equal(omitted.guardian_document, undefined);
    },
  );
});

test("modelo restringe criação e atualização ao user_id do chamador", async () => {
  const originalQuery = (await import("../../src/config/database.js")).default.query;
  const calls = [];
  const pool = (await import("../../src/config/database.js")).default;
  pool.query = async (sql, values) => {
    calls.push({ sql, values });
    return { rows: [{}] };
  };
  try {
    await studentModel.create({ ...input, student_document: null, guardian_document: null }, 19);
    await studentModel.update(12, { ...input, student_document: null, guardian_document: undefined }, 19);
    assert.equal(calls[0].values[6], 19);
    assert.match(calls[1].sql, /WHERE id = \$9\s+AND user_id = \$10/);
    assert.deepEqual(calls[1].values.slice(-2), [12, 19]);
  } finally {
    pool.query = originalQuery;
  }
});

test("aceita e normaliza CNPJ alfanumérico nos documentos do aluno e responsável", async () => {
  await withModel(
    "create",
    async (student, userId) => ({ ...student, user_id: userId }),
    async () => {
      const result = await studentService.createStudent(
        {
          ...input,
          student_document: "12.abc.345/01de-35",
          guardian_document: "12ABC34501DE35",
        },
        7,
      );

      assert.equal(result.student_document, "12ABC34501DE35");
      assert.equal(result.guardian_document, "12ABC34501DE35");
    },
  );
});

test("rejeita CNPJ alfanumérico inválido e caracteres Unicode nos documentos", async () => {
  await withModel(
    "create",
    async (student) => student,
    async () => {
      for (const document of ["12.ABC.345/01DE-36", "12.ſBC.345/01DE-48", "12AБC34501DE35"]) {
        await assert.rejects(
          studentService.createStudent(
            {
              ...input,
              student_document: document,
            },
            7,
          ),
          (error) => error.status === 400,
        );
      }
    },
  );
});
