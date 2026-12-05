import assert from "node:assert/strict";
import test from "node:test";

import { amountInWords } from "../../src/services/currencyInWords.js";

test("converte reais inteiros e centavos em português brasileiro", () => {
  assert.equal(amountInWords("1.00"), "um real");
  assert.equal(amountInWords("100.00"), "cem reais");
  assert.equal(amountInWords("1000001.00"), "um milhão e um reais");
  assert.equal(amountInWords("0.00"), "zero reais");
  assert.equal(amountInWords("1.01"), "um real e um centavo");
  assert.equal(amountInWords("1234.56"), "mil duzentos e trinta e quatro reais e cinquenta e seis centavos");
});

test("converte o limite monetário suportado e rejeita valores fora dele", () => {
  assert.equal(
    amountInWords("9999999999.99"),
    "nove bilhões novecentos e noventa e nove milhões novecentos e noventa e nove mil novecentos e noventa e nove reais e noventa e nove centavos",
  );
  assert.throws(() => amountInWords("10000000000.00"), RangeError);
});
