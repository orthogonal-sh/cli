import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../config.js", () => ({
  requireApiKey: vi.fn(() => "orth_test_key"),
  getApiKey: vi.fn(() => "orth_test_key"),
}));

import { apiRequest } from "../api.js";

function mockFetch(status: number, body: string) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("apiRequest error handling", () => {
  it("attaches _orthogonal and responseBody for a JSON error body", async () => {
    vi.stubGlobal(
      "fetch",
      mockFetch(
        400,
        JSON.stringify({
          success: false,
          error: "Parameter(s) out of range: limit=1000 (must be <= 100).",
          out_of_range: [{ name: "limit", value: 1000, max: 100 }],
          _orthogonal: { error: "orthogonal_endpoint_contract" },
        })
      )
    );

    await expect(apiRequest("/run", { method: "POST", body: {} })).rejects.toMatchObject({
      status: 400,
      orthogonal: { error: "orthogonal_endpoint_contract" },
      responseBody: { out_of_range: [{ name: "limit", value: 1000, max: 100 }] },
    });
  });

  it("does NOT attach responseBody when the error body is non-JSON", async () => {
    vi.stubGlobal("fetch", mockFetch(502, "<html>Bad Gateway</html>"));

    let caught: any;
    try {
      await apiRequest("/run", { method: "POST", body: {} });
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeDefined();
    // The real error message is preserved, and no `{}` masquerades as the body.
    expect(caught.message).toContain("502");
    expect(caught.responseBody).toBeUndefined();
  });

  it("formats a structured top-level error object instead of [object Object]", async () => {
    const payload = {
      error: {
        message: "Rate limit exceeded",
        code: "rate_limit_exceeded",
      },
    };
    vi.stubGlobal("fetch", mockFetch(429, JSON.stringify(payload)));

    let caught: any;
    try {
      await apiRequest("/run", { method: "POST", body: {} });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    expect(caught.status).toBe(429);
    expect(caught.message).not.toContain("[object Object]");
    expect(caught.message).toContain("Rate limit exceeded");
    expect(caught.message).toContain("rate_limit_exceeded");
    expect(caught.responseBody).toEqual(payload);
  });

  it("formats a nested upstream data.error object instead of [object Object]", async () => {
    const payload = {
      success: false,
      error: "Upstream API error",
      data: {
        error: {
          message: "Insufficient credits",
          type: "billing_error",
        },
      },
    };
    vi.stubGlobal("fetch", mockFetch(402, JSON.stringify(payload)));

    let caught: any;
    try {
      await apiRequest("/run", { method: "POST", body: {} });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    expect(caught.status).toBe(402);
    expect(caught.message).not.toContain("[object Object]");
    expect(caught.message).toContain("Upstream API error");
    expect(caught.message).toContain("Insufficient credits");
    expect(caught.message).toContain("billing_error");
    expect(caught.responseBody).toEqual(payload);
  });

  it("preserves HTTP status instead of throwing TypeError when an error body is JSON null", async () => {
    vi.stubGlobal("fetch", mockFetch(503, "null"));

    let caught: any;
    try {
      await apiRequest("/run", { method: "POST", body: {} });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    expect(caught).not.toBeInstanceOf(TypeError);
    expect(caught.status).toBe(503);
    expect(caught.message).toContain("503");
    expect(caught.responseBody).toBeUndefined();
  });

  it("returns null cleanly on a 200 response with JSON null body", async () => {
    vi.stubGlobal("fetch", mockFetch(200, "null"));

    await expect(apiRequest("/me")).resolves.toBeNull();
  });

  it("handles null entries in data.errors without losing status or valid error details", async () => {
    const payload = {
      success: false,
      error: "Validation failed",
      data: {
        errors: [null, { details: "email is required" }],
      },
    };
    vi.stubGlobal("fetch", mockFetch(400, JSON.stringify(payload)));

    let caught: any;
    try {
      await apiRequest("/run", { method: "POST", body: {} });
    } catch (e) {
      caught = e;
    }

    expect(caught).toBeDefined();
    expect(caught).not.toBeInstanceOf(TypeError);
    expect(caught.status).toBe(400);
    expect(caught.message).toContain("Validation failed");
    expect(caught.message).toContain("email is required");
    expect(caught.responseBody).toEqual(payload);
  });
});
