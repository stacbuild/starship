declare module "bun" {
  namespace diff {
    function arrays<T>(
      oldArray: ReadonlyArray<T>,
      newArray: ReadonlyArray<T>,
    ): Array<{ value: Array<T>; added: boolean; removed: boolean; count: number }>;
  }
}
