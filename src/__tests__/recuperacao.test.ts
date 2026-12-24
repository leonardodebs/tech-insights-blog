import { describe, it, expect } from "vitest";
import { lerRetornoDeAuth } from "../lib/recuperacao";

describe("lerRetornoDeAuth", () => {
  it("reconhece o link de recuperação válido", () => {
    expect(lerRetornoDeAuth("#access_token=abc&refresh_token=def&type=recovery")).toBe("recuperacao");
  });

  it("reconhece o link expirado", () => {
    expect(lerRetornoDeAuth("#error=access_denied&error_code=otp_expired&sb=")).toBe("erro");
  });

  it("não interfere nas rotas do site", () => {
    for (const hash of ["", "#", "#/", "#/admin", "#/privacidade", "#/admin?error=x", "#secao"]) {
      expect(lerRetornoDeAuth(hash)).toBeNull();
    }
  });

  it("ignora token que não é de recuperação", () => {
    expect(lerRetornoDeAuth("#access_token=abc&type=signup")).toBeNull();
  });
});
