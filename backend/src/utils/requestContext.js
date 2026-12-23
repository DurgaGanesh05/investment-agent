import { AsyncLocalStorage } from "node:async_hooks";

const requestContextStorage = new AsyncLocalStorage();

export const runWithRequestContext = (context, fn) => {
  return requestContextStorage.run(context, fn);
};

export const getRequestContext = () => {
  return requestContextStorage.getStore() ?? null;
};

export const getRequestId = () => {
  return requestContextStorage.getStore()?.requestId ?? null;
};
