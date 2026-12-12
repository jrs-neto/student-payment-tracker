import { studentModel } from "../models/studentModel.js";
import { validateBrazilianDocument } from "./receiptService.js";

// Validação do ID do usuário autenticado
const validateUserId = (userId) => {
  if (!Number.isInteger(userId) || userId <= 0) {
    const error = createSafeError("Usuário autenticado inválido.");
    error.status = 401;
    throw error;
  }
};

// Validação do formato de e-mail
function createSafeError(message) {
  const error = new Error(message);
  error.isSafe = true;
  return error;
}

const isValidEmail = (email) => {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  return emailRegex.test(email);
};

// Validação dos campos permitidos
const validateAllowedKeys = (payload, allowedKeys) => {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return false;
  }

  const keys = Object.keys(payload);

  if (keys.length === 0) return false;

  return keys.every((key) => allowedKeys.includes(key));
};

// Processamento dos e-mails opcionais
const processEmail = (email, fieldName) => {
  if (email === undefined || email === null) {
    return null;
  }

  if (typeof email !== "string" || email.length > 150) {
    const error = createSafeError(`O campo ${fieldName} deve possuir no máximo 150 caracteres.`);
    error.status = 400;
    throw error;
  }

  const trimmed = email.trim();

  if (trimmed === "") {
    return null;
  }

  if (!isValidEmail(trimmed)) {
    const error = createSafeError(`O formato do campo ${fieldName} é inválido.`);
    error.status = 400;
    throw error;
  }

  return trimmed.toLowerCase();
};

const processDocument = (document, fieldName) => {
  if (document === undefined || document === null) return null;

  if (typeof document !== "string" || document.length > 32 || !/^[A-Za-z0-9./\-\s]*$/.test(document)) {
    const error = createSafeError(`O campo ${fieldName} deve conter um CPF ou CNPJ válido.`);
    error.status = 400;
    throw error;
  }

  const normalized = document.replace(/[./\-\s]/g, "").toUpperCase();

  if (!normalized) return null;

  return validateBrazilianDocument(normalized, fieldName);
};

export const studentService = {
  async createStudent(body, userId) {
    validateUserId(userId);

    const allowedKeys = ["name", "guardian_name", "guardian_email", "email", "student_document", "guardian_document"];

    if (!validateAllowedKeys(body, allowedKeys)) {
      const error = createSafeError(
        "Payload inválido. O corpo da requisição deve conter apenas name, guardian_name, guardian_email, email, student_document e guardian_document.",
      );
      error.status = 400;
      throw error;
    }

    const { name, guardian_name, guardian_email, email } = body;

    if (!name || typeof name !== "string" || name.trim() === "" || name.length > 150) {
      const error = createSafeError("O campo name é obrigatório e deve possuir no máximo 150 caracteres.");
      error.status = 400;
      throw error;
    }

    let processedGuardianName = null;

    if (guardian_name !== undefined && guardian_name !== null) {
      if (typeof guardian_name !== "string" || guardian_name.length > 150) {
        const error = createSafeError("O campo guardian_name deve possuir no máximo 150 caracteres.");
        error.status = 400;
        throw error;
      }

      const trimmed = guardian_name.trim();
      processedGuardianName = trimmed === "" ? null : trimmed;
    }

    const processedGuardianEmail = processEmail(guardian_email, "guardian_email");
    const processedEmail = processEmail(email, "email");

    return studentModel.create(
      {
        name: name.trim(),
        guardian_name: processedGuardianName,
        guardian_email: processedGuardianEmail,
        email: processedEmail,
        student_document: processDocument(body.student_document, "student_document"),
        guardian_document: processDocument(body.guardian_document, "guardian_document"),
      },
      userId,
    );
  },

  async listStudents(statusQuery, userId) {
    validateUserId(userId);

    let statusFilter = null;

    if (statusQuery !== undefined) {
      if (statusQuery === "active") {
        statusFilter = "active";
      } else if (statusQuery === "inactive") {
        statusFilter = "inactive";
      } else {
        const error = createSafeError('Parâmetro "status" inválido. Utilize "active" ou "inactive".');
        error.status = 400;
        throw error;
      }
    }

    return studentModel.findAll(statusFilter, userId);
  },

  async getStudentById(idParam, userId) {
    validateUserId(userId);

    const id = Number(idParam);

    if (!Number.isInteger(id) || id <= 0) {
      const error = createSafeError("ID de aluno inválido.");
      error.status = 400;
      throw error;
    }

    const student = await studentModel.findById(id, userId);

    if (!student) {
      const error = createSafeError("Aluno não encontrado.");
      error.status = 404;
      throw error;
    }

    return student;
  },

  async updateStudent(idParam, body, userId) {
    validateUserId(userId);

    const id = Number(idParam);

    if (!Number.isInteger(id) || id <= 0) {
      const error = createSafeError("ID de aluno inválido.");
      error.status = 400;
      throw error;
    }

    const allowedKeys = ["name", "guardian_name", "guardian_email", "email", "student_document", "guardian_document"];

    if (!validateAllowedKeys(body, allowedKeys)) {
      const error = createSafeError("Payload inválido. Envie apenas os campos permitidos do aluno.");
      error.status = 400;
      throw error;
    }

    const { name, guardian_name, guardian_email, email } = body;

    if (!name || typeof name !== "string" || name.trim() === "" || name.length > 150) {
      const error = createSafeError("O campo name é obrigatório para a atualização.");
      error.status = 400;
      throw error;
    }

    let processedGuardianName = null;

    if (guardian_name !== undefined && guardian_name !== null) {
      if (typeof guardian_name !== "string" || guardian_name.length > 150) {
        const error = createSafeError("O campo guardian_name deve possuir no máximo 150 caracteres.");
        error.status = 400;
        throw error;
      }

      const trimmed = guardian_name.trim();
      processedGuardianName = trimmed === "" ? null : trimmed;
    }

    const processedGuardianEmail = processEmail(guardian_email, "guardian_email");
    const processedEmail = processEmail(email, "email");

    const updatedStudent = await studentModel.update(
      id,
      {
        name: name.trim(),
        guardian_name: processedGuardianName,
        guardian_email: processedGuardianEmail,
        email: processedEmail,
        student_document: Object.hasOwn(body, "student_document")
          ? processDocument(body.student_document, "student_document")
          : undefined,
        guardian_document: Object.hasOwn(body, "guardian_document")
          ? processDocument(body.guardian_document, "guardian_document")
          : undefined,
      },
      userId,
    );

    if (!updatedStudent) {
      const error = createSafeError("Aluno não encontrado para atualização.");
      error.status = 404;
      throw error;
    }

    return updatedStudent;
  },

  async updateStudentStatus(idParam, body, userId) {
    validateUserId(userId);

    const id = Number(idParam);

    if (!Number.isInteger(id) || id <= 0) {
      const error = createSafeError("ID de aluno inválido.");
      error.status = 400;
      throw error;
    }

    const allowedKeys = ["is_active"];

    if (!validateAllowedKeys(body, allowedKeys)) {
      const error = createSafeError("Payload inválido. Envie apenas o campo is_active.");
      error.status = 400;
      throw error;
    }

    const { is_active } = body;

    if (typeof is_active !== "boolean") {
      const error = createSafeError("O campo is_active deve ser um valor booleano.");
      error.status = 400;
      throw error;
    }

    const updatedStudent = await studentModel.updateStatus(id, is_active, userId);

    if (!updatedStudent) {
      const error = createSafeError("Aluno não encontrado para alteração de status.");
      error.status = 404;
      throw error;
    }

    return updatedStudent;
  },
};
