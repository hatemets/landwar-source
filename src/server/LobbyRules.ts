// Who may create and list lobbies. Pure functions, so the worker and the tests
// use the same rules. Anyone, a guest too, may join a lobby.

// Only an account may create a lobby. A guest may not.
export function canCreateLobby(kind: "user" | "guest"): boolean {
  return kind === "user";
}

// Only an account may list a lobby for other players to find.
export function canListLobby(kind: "user" | "guest"): boolean {
  return kind === "user";
}
