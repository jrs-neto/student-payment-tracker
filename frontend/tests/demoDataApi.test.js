import test from "node:test";
import assert from "node:assert/strict";
import { createDemoApi } from "../src/services/demoDataApi.js";

function fixtureApi() {
  const seedStudents = [
    {
      id: 1,
      name: "Ana Demo",
      guardian_name: "Responsável",
      guardian_email: "a@example.test",
      email: "ana@example.test",
      is_active: true,
    },
    {
      id: 2,
      name: "Beto Demo",
      guardian_name: null,
      guardian_email: null,
      email: null,
      is_active: true,
    },
  ];

  const seedMonth = { id: 10, year: 2026, month: 11 };

  const seedRecords = [
    {
      id: 100,
      student_id: 1,
      reference_month_id: 10,
      student_name: "Ana Demo",
      amount: "100.00",
      due_date: "2026-11-10",
      is_paid: false,
    },
  ];

  let reads = 0;
  let writes = 0;

  return {
    stats: () => ({ reads, writes }),

    get: async (path) => {
      reads += 1;

      if (path === "/students") return { data: structuredClone(seedStudents) };

      if (path === "/months") return { data: [structuredClone(seedMonth)] };

      if (path === "/months/10/records") {
        return {
          data: {
            month: structuredClone(seedMonth),
            records: structuredClone(seedRecords),
            financialSummary: {
              total_expected: "100.00",
              total_paid: "0.00",
              total_pending: "100.00",
            },
          },
        };
      }

      throw new Error(`Unexpected read ${path}`);
    },

    post: async () => {
      writes += 1;
      throw new Error("network write must not occur");
    },

    put: async () => {
      writes += 1;
      throw new Error("network write must not occur");
    },

    patch: async () => {
      writes += 1;
      throw new Error("network write must not occur");
    },

    delete: async () => {
      writes += 1;
      throw new Error("network write must not occur");
    },
  };
}

test("demo CRUD stays in memory, updates summaries, and reset restores server seed", async () => {
  const sourceApi = fixtureApi();
  const demoApi = createDemoApi(sourceApi);

  const createdStudent = await demoApi.post("/students", {
    name: "Carla Demo",
    guardian_name: "Rita",
    guardian_email: "rita@example.test",
    email: " CARLA@EXAMPLE.TEST ",
  });

  assert.equal(createdStudent.data.name, "Carla Demo");
  assert.equal(createdStudent.data.email, "carla@example.test");

  await demoApi.put(`/students/${createdStudent.data.id}`, {
    name: "Carla Atualizada",
    guardian_name: "Rita",
    guardian_email: "rita@example.test",
    email: "carla.atualizada@example.test",
  });

  await demoApi.patch(`/students/${createdStudent.data.id}/status`, {
    is_active: false,
  });

  const inactiveStudents = (await demoApi.get("/students?status=inactive")).data;

  assert.equal(inactiveStudents[0].name, "Carla Atualizada");
  assert.equal(inactiveStudents[0].email, "carla.atualizada@example.test");

  await demoApi.patch(`/students/${createdStudent.data.id}/status`, {
    is_active: true,
  });

  const createdRecord = await demoApi.post("/months/10/records", {
    student_id: createdStudent.data.id,
    student_name: "Carla Atualizada",
    amount: "250.00",
    due_date: "2026-11-20",
  });

  const recordId = createdRecord.data.id;

  await demoApi.put(`/months/records/${recordId}`, {
    amount: "300.00",
    due_date: "2026-11-22",
  });

  await demoApi.patch(`/months/records/${recordId}/payment`, {
    is_paid: true,
  });

  let monthData = (await demoApi.get("/months/10/records")).data;

  assert.equal(monthData.records.find((entry) => entry.id === recordId).is_paid, true);
  assert.equal(monthData.financialSummary.total_expected, 400);
  assert.equal(monthData.financialSummary.total_paid, 300);

  await demoApi.delete(`/months/records/${recordId}`);
  await demoApi.delete(`/students/${createdStudent.data.id}`);

  assert.equal((await demoApi.get("/students")).data.length, 2);
  assert.equal((await demoApi.get("/months/10/records")).data.records.length, 1);

  const copiedMonth = await demoApi.post("/months/copy", {
    source_reference_id: 10,
    target_year: 2026,
    target_month: 12,
  });

  assert.equal(copiedMonth.data.copied_count, 1);
  assert.equal((await demoApi.get("/months")).data.length, 2);

  await demoApi.delete(`/months/${copiedMonth.data.target_reference_month.id}`);

  assert.equal((await demoApi.get("/months")).data.length, 1);

  assert.equal(sourceApi.stats().writes, 0);

  demoApi.reset();

  assert.equal((await demoApi.get("/students")).data.length, 2);

  monthData = (await demoApi.get("/months/10/records")).data;

  assert.equal(monthData.records.length, 1);
  assert.equal(monthData.records[0].amount, "100.00");

  assert.equal(sourceApi.stats().writes, 0);
});

test("demo rejects invalid student email", async () => {
  const demoApi = createDemoApi(fixtureApi());

  await assert.rejects(
    demoApi.post("/students", {
      name: "Aluno Inválido",
      email: "email-invalido",
    }),
    /E-mail do aluno inválido/,
  );

  await assert.rejects(
    demoApi.put("/students/1", {
      name: "Ana Demo",
      email: "email-invalido",
    }),
    /E-mail do aluno inválido/,
  );
});

test("demo receipts are created and listed in memory, and email and PDF actions stay simulated", async () => {
  const sourceApi = fixtureApi();
  const demoApi = createDemoApi(sourceApi);
  await demoApi.patch("/months/records/100/payment", { is_paid: true });

  const payload = {
    monthly_record_id: 100,
    amount_received: "100.00",
    payer_name: "Ana Demo",
    payer_document: null,
    preposition: "à",
    description: "Mensalidade de novembro",
    issuer_name: "Conta Demo",
    issuer_institution_name: "Escola de Demonstração",
    issuer_document: null,
    issuer_phone: null,
    city: "São Paulo",
    payment_date: "2026-11-10",
    payment_method: "Pix",
    two_copies: false,
    recipient_email: "a@example.test",
  };

  const created = await demoApi.post("/receipts", payload);
  assert.equal(created.status, 201);
  assert.equal(created.data.payer_name, payload.payer_name);
  assert.equal(created.data.issuer_institution_name, "Escola de Demonstração");
  await demoApi.patch("/profile", { institution_name: "Outra escola" });
  assert.equal((await demoApi.get(`/receipts/${created.data.id}`)).data.issuer_institution_name, "Escola de Demonstração");
  assert.equal((await demoApi.get("/receipts")).data.length, 1);
  assert.equal(
    (await demoApi.post(`/receipts/${created.data.id}/email`, { recipient_email: "novo@example.test" })).data.message,
    "Envio de demonstração simulado; nenhum e-mail foi enviado.",
  );
  assert.equal((await demoApi.get(`/receipts/${created.data.id}`)).data.recipient_email, "novo@example.test");
  await assert.rejects(
    demoApi.post(`/receipts/${created.data.id}/email`, { recipient_email: "email-invalido" }),
    /E-mail do destinatário inválido/,
  );
  const pdf = await demoApi.get(`/receipts/${created.data.id}/pdf`, { responseType: "blob" });
  assert.match(pdf.data.type, /text\/plain/);
  assert.match(await pdf.data.text(), /simulação/i);
  assert.equal(sourceApi.stats().writes, 0);

  demoApi.reset();
  assert.equal((await demoApi.get("/receipts")).data.length, 0);
  const independent = await demoApi.post("/receipts", { ...payload, monthly_record_id: null });
  assert.equal(independent.data.monthly_record_id, null);
  assert.equal((await demoApi.get("/receipts")).data.length, 1);
  assert.equal(sourceApi.stats().writes, 0);
});

test("demo receipt operations reject unpaid links and unknown routes without forwarding", async () => {
  const sourceApi = fixtureApi();
  const demoApi = createDemoApi(sourceApi);

  await assert.rejects(demoApi.post("/receipts", { monthly_record_id: 100 }), /paga/i);
  const readsBeforeUnknownRoute = sourceApi.stats().reads;
  await assert.rejects(demoApi.get("/unknown-resource"), /não autorizada/i);
  assert.equal(sourceApi.stats().reads, readsBeforeUnknownRoute);
  assert.equal(sourceApi.stats().writes, 0);
});

test("demo receipt emission rejects invalid CPF and numeric or alphanumeric CNPJ documents", async () => {
  const demoApi = createDemoApi(fixtureApi());
  const basePayload = {
    monthly_record_id: null,
    amount_received: "25.00",
    payer_name: "Pagador Demo",
    payer_document: null,
    preposition: "à",
    description: "Pagamento independente",
    issuer_name: "Emissor Demo",
    issuer_document: null,
    issuer_phone: null,
    city: "São Paulo",
    payment_date: "2026-12-05",
    payment_method: "Pix",
    two_copies: false,
    recipient_email: null,
  };

  for (const document of ["529.982.247-24", "11.222.333/0001-82", "12.ABC.345/01DE-36"]) {
    await assert.rejects(
      demoApi.post("/receipts", { ...basePayload, payer_document: document }),
      /CPF|CNPJ|documento/i,
    );
    await assert.rejects(
      demoApi.post("/receipts", { ...basePayload, issuer_document: document }),
      /CPF|CNPJ|documento/i,
    );
  }

  const accepted = await demoApi.post("/receipts", {
    ...basePayload,
    payer_document: "12.abc.345/01de-35",
    issuer_document: "   ",
  });
  assert.equal(accepted.data.payer_document, "12.ABC.345/01DE-35");
  assert.equal(accepted.data.issuer_document, null);
});

test("demo profile and avatar remain in memory and reset without forwarding writes", async () => {
  const sourceApi = fixtureApi();
  const demoApi = createDemoApi(sourceApi);
  const initialProfile = (await demoApi.get("/profile")).data;

  const updated = await demoApi.patch("/profile", {
    professional_name: "Professora de Demonstração",
    tax_document: null,
    phone: null,
    city: "Recife",
    institution_name: "Colégio Recife",
  });
  assert.equal(updated.data.city, "Recife");
  assert.equal(updated.data.institution_name, "Colégio Recife");

  const image = new Blob(["demo image"], { type: "image/png" });
  const savedAvatar = await demoApi.put("/profile/avatar", image);
  assert.equal(savedAvatar.data.has_avatar, true);
  assert.equal((await demoApi.get("/profile/avatar")).data.type, "image/png");
  await demoApi.delete("/profile/avatar");
  assert.equal((await demoApi.get("/profile")).data.has_avatar, false);

  demoApi.reset();
  assert.deepEqual((await demoApi.get("/profile")).data, initialProfile);
  assert.equal(sourceApi.stats().writes, 0);
});
