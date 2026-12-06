import test from "node:test";
import assert from "node:assert/strict";
import {
  bindUserMenuDismissal,
  getHeaderDisplayName,
  getMenuFocusIndex,
  getUserInitials,
  mergeIssuerProfileValues,
  shouldDismissUserMenu,
} from "../src/services/userDisplay.js";
import { getProfileValidationError } from "../src/services/profileValidation.js";

test("cabeçalho usa somente nome e sobrenome e recorre ao nome da conta", () => {
  assert.equal(getHeaderDisplayName("  Maria de Lourdes Silva  ", "Nome da Conta"), "Maria Silva");
  assert.equal(getHeaderDisplayName("", "Nome da Conta"), "Nome Conta");
  assert.equal(getUserInitials("Maria Silva"), "MS");
  assert.equal(getUserInitials(""), "?");
});

test("campos do emissor são preenchidos sem sobrescrever campos editados", () => {
  const current = { issuer_name: "Nome da Conta", issuer_document: "manual", issuer_phone: "", city: "" };
  const next = mergeIssuerProfileValues(
    current,
    {
      professional_name: "Nome Profissional",
      tax_document: "perfil",
      phone: "123",
      city: "Recife",
    },
    "Nome da Conta",
    new Set(["issuer_document"]),
  );
  assert.deepEqual(next, {
    issuer_name: "Nome Profissional",
    issuer_document: "manual",
    issuer_phone: "123",
    city: "Recife",
  });
});

test("validação do perfil permite documento fiscal vazio e valida quando preenchido", () => {
  assert.equal(
    getProfileValidationError({
      professional_name: "",
      tax_document: "",
      phone: "",
      city: "",
    }),
    null,
  );

  assert.equal(
    getProfileValidationError({
      professional_name: "",
      tax_document: "   ",
      phone: "",
      city: "",
    }),
    null,
  );

  assert.equal(
    getProfileValidationError({
      professional_name: "",
      tax_document: null,
      phone: "",
      city: "",
    }),
    null,
  );

  assert.match(
    getProfileValidationError({
      professional_name: "Nome",
      tax_document: "11111111111",
      phone: "",
      city: "",
    }),
    /CPF ou CNPJ/,
  );

  assert.match(
    getProfileValidationError({
      professional_name: "x".repeat(151),
      tax_document: "",
      phone: "",
      city: "",
    }),
    /150 caracteres/,
  );
});

test("menu fecha por clique fora ou Escape, sem fechar ao clicar dentro", () => {
  const inside = {};
  const outside = {};
  const root = { contains: (target) => target === inside };
  assert.equal(shouldDismissUserMenu({ type: "pointerdown", target: inside }, root), false);
  assert.equal(shouldDismissUserMenu({ type: "pointerdown", target: outside }, root), true);
  assert.equal(shouldDismissUserMenu({ type: "keydown", key: "Escape" }, root), true);
  assert.equal(shouldDismissUserMenu({ type: "keydown", key: "Enter" }, root), false);

  const handlers = new Map();
  const fakeDocument = {
    addEventListener(type, callback) {
      handlers.set(type, callback);
    },
    removeEventListener(type) {
      handlers.delete(type);
    },
  };
  let dismissed = 0;
  let focused = 0;
  const cleanup = bindUserMenuDismissal(
    fakeDocument,
    root,
    () => {
      dismissed += 1;
    },
    {
      focus() {
        focused += 1;
      },
    },
  );
  handlers.get("pointerdown")({ type: "pointerdown", target: outside });
  handlers.get("keydown")({ type: "keydown", key: "Escape" });
  cleanup();
  assert.equal(dismissed, 2);
  assert.equal(focused, 1);
  assert.equal(handlers.size, 0);
});

test("menu navega pelos itens com setas, Home e End", () => {
  assert.equal(getMenuFocusIndex("ArrowDown", 2, 3), 0);
  assert.equal(getMenuFocusIndex("ArrowUp", 0, 3), 2);
  assert.equal(getMenuFocusIndex("ArrowUp", -1, 3), 2);
  assert.equal(getMenuFocusIndex("Home", 2, 3), 0);
  assert.equal(getMenuFocusIndex("End", 0, 3), 2);
  assert.equal(getMenuFocusIndex("Tab", 1, 3), 1);
});
