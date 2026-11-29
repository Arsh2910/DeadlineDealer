import { afterEach, describe, expect, it, vi } from "vitest";
import { extractDeadline } from "./extraction-service.js";
import { extractionFixtures } from "./fixtures.js";

describe("Ollama deadline extraction", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it("requests structured output and validates the returned extraction", async () => {
    const fixture = extractionFixtures[0]!;
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          message: {
            content: JSON.stringify(fixture.expected),
          },
        }),
        {
          status: 200,
          headers: { "content-type": "application/json" },
        },
      ),
    );

    vi.stubGlobal("fetch", fetchMock);
    vi.stubEnv("AI_PROVIDER", "ollama");
    vi.stubEnv("OLLAMA_BASE_URL", "http://localhost:11434/");
    vi.stubEnv("OLLAMA_MODEL", "qwen3.5:4b");

    await expect(
      extractDeadline({
        preferences: {
          relevantCategories: ["assignment"],
          blockedCategories: ["shopping"],
        },
        email: {
          subject: fixture.subject,
          body: fixture.body,
          receivedAt: fixture.receivedAt,
          userTimezone: fixture.userTimezone,
        },
      }),
    ).resolves.toEqual(fixture.expected);

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      "http://localhost:11434/api/chat",
      expect.objectContaining({ method: "POST" }),
    );

    const request = JSON.parse(
      String(fetchMock.mock.calls[0]?.[1]?.body),
    ) as Record<string, unknown>;

    expect(request).toMatchObject({
      model: "qwen3.5:4b",
      stream: false,
      think: false,
      options: { temperature: 0, num_predict: 512 },
    });
    expect(request.format).toBeTypeOf("object");
  });
});
