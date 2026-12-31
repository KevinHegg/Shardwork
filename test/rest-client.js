// Exercise the source or the identical standalone dashboard deployment.
export async function restClient(base) {
  let serve;
  if (process.env.REST_BUNDLE) {
    const before = globalThis.Deno.serve;
    globalThis.Deno.serve = (fn) => (serve = fn);
    try {
      await import(process.env.REST_BUNDLE);
    } finally {
      globalThis.Deno.serve = before;
    }
  } else {
    serve = (await import("../supabase/functions/research-api/rest.js")).rest;
  }
  return async (path, token, body, init = {}) => {
    const response = await serve(
      new Request(base + "/functions/v1/research-api" + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "content-type": "application/json",
          ...(token ? { authorization: "Bearer " + token } : {}),
        },
        body: JSON.stringify(body),
        ...init,
      }),
    );
    return {
      status: response.status,
      headers: response.headers,
      body: response.status === 204 ? null : await response.json(),
    };
  };
}
