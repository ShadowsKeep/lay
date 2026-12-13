import { CoreApiClient } from 'twenty-client-sdk/core';
import { defineLogicFunction } from 'twenty-sdk/define';

export const fake = defineLogicFunction({ name: 'fake-from-test', handler: async () => undefined });
export const run = () => new CoreApiClient().mutation({ createFakeThing: { __args: {}, id: true } });
