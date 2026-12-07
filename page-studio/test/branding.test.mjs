import { test } from "node:test";
import assert from "node:assert/strict";
import { templateBranding } from "../../branding/apply.cjs";

test("system-template branding preserves recipient variables and authentication tokens", () => {
  const template = '<title>Welcome to Ghost</title><p>{{invitedByName}} invited {{email}}</p><a href="{{resetUrl}}">Reset password</a><p>{{token}}</p><img src="https://static.ghost.org/v4.0.0/images/ghost-orb-2.png" alt="Ghost">';
  const result = templateBranding(template, "reset-password.html");
  assert(!/\bGhost\b|static\.ghost\.org/.test(result));
  for (const variable of ["{{invitedByName}}", "{{email}}", "{{resetUrl}}", "{{token}}"]) assert(result.includes(variable));
  assert(result.includes("{{productName}}"));
  assert(!result.includes("static.ghost.org"));
});
test("invitation branding replaces vendor marketing claims with product-specific guidance", () => {
  const template = "<p style=\"color:#333\"><strong>{{blogName}}</strong> is using Ghost to publish things on the internet! {{invitedByName}} has invited you to join.</p><p><strong>No idea what Ghost is?</strong> Writers around the world use Ghost.</p>";
  const result = templateBranding(template, "invite-user.html");
  assert(result.includes("{{invitedByName}} has invited you to join <strong>{{blogName}}</strong>"));
  assert(!/Writers around the world|\bGhost\b/.test(result));
  assert(result.includes("Manage pages and email updates with {{productName}}."));
  assert(result.includes('style="color:#333"'));
});
