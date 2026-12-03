/** E-93: private, expiring links to a client document, and the WhatsApp click-to-chat link. */
import { beforeAll, describe, expect, it } from "vitest";
import {
  SHARE_DAYS,
  shareToken,
  shareUrl,
  verifyShareToken,
  whatsappDigits,
  whatsappLink,
} from "@/server/services/share-links";

beforeAll(() => {
  process.env.AUTH_SECRET = "unit-test-secret";
  process.env.APP_URL = "https://os.example.lk/";
});

const NOW = new Date("2026-12-02T10:00:00Z");
const FILE = "cmx5zl6im0007tp6kr6hc24im";

describe("E-93 client links", () => {
  it("opens the file it was made for, until it expires", () => {
    const { token, expires } = shareToken(FILE, NOW);
    expect(verifyShareToken(token, NOW)).toBe(FILE);
    expect(expires.getTime() - NOW.getTime()).toBe(SHARE_DAYS * 86400_000);
    expect(verifyShareToken(token, new Date(expires.getTime() + 1000))).toBeNull();
    expect(shareUrl(token)).toBe(`https://os.example.lk/share/${token}`);
  });

  it("refuses a link that was changed, or signed with another key", () => {
    const { token } = shareToken(FILE, NOW);
    const [, exp, sig] = token.split(".");
    expect(verifyShareToken(`cmx5zl6im0007tp6kr6hc99zz.${exp}.${sig}`, NOW)).toBeNull();
    expect(verifyShareToken(`${FILE}.${Number(exp) + 86400}.${sig}`, NOW)).toBeNull();
    expect(verifyShareToken(`${FILE}.${exp}.${sig.slice(0, -1)}A`, NOW)).toBeNull();
    expect(verifyShareToken("not-a-token", NOW)).toBeNull();
    process.env.AUTH_SECRET = "another-secret";
    expect(verifyShareToken(token, NOW)).toBeNull();
    process.env.AUTH_SECRET = "unit-test-secret";
  });

  it("turns Sri Lankan numbers into WhatsApp's international form", () => {
    expect(whatsappDigits("077 123 4567")).toBe("94771234567");
    expect(whatsappDigits("+94 77 123 4567")).toBe("94771234567");
    expect(whatsappDigits("771234567")).toBe("94771234567");
    expect(whatsappDigits("+44 20 7946 0958")).toBe("442079460958");
    expect(whatsappDigits("12")).toBeNull();
    expect(whatsappDigits(null)).toBeNull();
    expect(whatsappLink("94771234567", "Hi & bye")).toBe("https://wa.me/94771234567?text=Hi%20%26%20bye");
  });
});
