import { describe, expect, it } from "vitest";
import { canCreateLobby, canListLobby } from "../../src/server/LobbyRules";

describe("lobby rules", () => {
  it("lets only an account create a lobby", () => {
    expect(canCreateLobby("user")).toBe(true);
    expect(canCreateLobby("guest")).toBe(false);
  });

  it("lets only an account list a lobby", () => {
    expect(canListLobby("user")).toBe(true);
    expect(canListLobby("guest")).toBe(false);
  });
});
