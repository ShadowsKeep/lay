export const getDataClient = () => ({
  query: async (selection: unknown) => selection,
  mutation: async (selection: unknown) => selection,
});
