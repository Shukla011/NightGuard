export function lookupName(accounts: { id: string; name: string }[], id: string) {
  const account = accounts.find(entry => entry.id === id);
  return account?.name ?? null;
}
