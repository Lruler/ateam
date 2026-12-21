import { describe, expect, it } from "vitest";
import { browserAddress } from "./browser-address";

describe("browser sidebar input", () => {
  it("sends only search terms to Bing", () => {
    const target = browserAddress("杭州 一周天气 & 出行")!;
    expect(target.kind).toBe("web");
    const parsed = new URL(target.url);
    expect(parsed.origin).toBe("https://www.bing.com");
    expect(parsed.searchParams.get("q")).toBe("杭州 一周天气 & 出行");
  });
  it("opens a hostname and preserves explicit paths, fragments and parameters", () => {
    expect(browserAddress(" example.org/docs?x=1#more ")).toEqual({
      kind: "web",
      url: "https://example.org/docs?x=1#more",
    });
    expect(browserAddress("http://example.org:8080/file")).toEqual({
      kind: "web",
      url: "http://example.org:8080/file",
    });
  });
  it.each(["localhost:3000", "127.0.0.1:9090/test", "[::1]:8080"])("keeps %s in Inspector", (s) => {
    expect(browserAddress(s)?.kind).toBe("local");
    expect(browserAddress("http://" + s)?.kind).toBe("local");
  });
  it.each([
    "",
    "javascript:alert(1)",
    "chrome://settings",
    "file:///tmp",
    "data:text/html,hi",
    "https://user:password@example.org",
    "localhost:0",
    "127.1",
    "https://",
  ])("never searches or opens %s", (s) => expect(browserAddress(s)).toBeNull());
});
