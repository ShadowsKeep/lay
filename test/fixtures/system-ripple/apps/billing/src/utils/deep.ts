export const step1 = async (c: any) => step2(c);
export const step2 = async (c: any) => step3(c);
export const step3 = async (c: any) => step4(c);
export const step4 = async (c: any) => step5(c);
export const step5 = async (c: any) => step6(c);
export const step6 = async (c: any) => step7(c);
export const step7 = async (c: any) => step8(c);
export const step8 = async (c: any) => step9(c);
export const step9 = async (c: any) => step10(c);
export const step10 = async (c: any) => {
  await c.mutation({ createInvoice: { __args: { data: { number: 'deep' } }, id: true } });
};
