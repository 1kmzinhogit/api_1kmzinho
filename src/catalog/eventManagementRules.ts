export function confirmCatalogRemoval(name: string, confirmation: unknown) {
  if (typeof confirmation !== 'string' || !name.trim() || confirmation.trim() !== name.trim()) {
    throw new Error('Digite o nome da corrida exatamente como aparece para confirmar a exclusão.')
  }
}
