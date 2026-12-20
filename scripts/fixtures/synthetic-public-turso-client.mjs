export function createClient({ url, authToken }) {
  const endpoint = `${url.replace(/\/$/, "")}/_synthetic_sql`;
  const send = async payload => {
    const response = await fetch(endpoint, { method: "POST", headers: {
      authorization: `Bearer ${authToken}`, "content-type": "application/json",
    }, body: JSON.stringify(payload) });
    if (!response.ok) throw new Error("SYNTHETIC_PUBLIC_SQL_UNAVAILABLE");
    return response.json();
  };
  return { execute: statement => send({ statement }), batch: statements => send({ statements }), close() {} };
}
