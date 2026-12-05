import test from "node:test";
import assert from "node:assert/strict";
import { validateBrazilianDocument } from "../src/services/receiptValidation.js";

test("Brazilian document validation accepts blank, valid CPF and numeric CNPJ and rejects invalid check digits", () => {
  for (const empty of ["", "   ", null, undefined]) assert.equal(validateBrazilianDocument(empty), true);
  assert.equal(validateBrazilianDocument("529.982.247-25"), true);
  assert.equal(validateBrazilianDocument("529.982.247-24"), false);
  assert.equal(validateBrazilianDocument("11.222.333/0001-81"), true);
  assert.equal(validateBrazilianDocument("11.222.333/0001-82"), false);
});

test("Brazilian document validation supports alphanumeric CNPJ and rejects invalid characters and DVs", () => {
  assert.equal(validateBrazilianDocument("12.ABC.345/01DE-35"), true);
  assert.equal(validateBrazilianDocument("12.abc.345/01de-35"), true);
  assert.equal(validateBrazilianDocument("12.ABC.345/01DE-36"), false);
  assert.equal(validateBrazilianDocument("12.ſBC.345/01DE-35"), false);
  assert.equal(validateBrazilianDocument("１２.ABC.345/01DE-35"), false);
  assert.equal(validateBrazilianDocument("12.😀BC.345/01DE-35"), false);
});
