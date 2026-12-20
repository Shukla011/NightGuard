export function pageCount(total: number, size: number) {
  return -Math.floor(-total / size);
}
