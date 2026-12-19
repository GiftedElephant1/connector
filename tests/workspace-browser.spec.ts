import { expect, test, type Page } from "@playwright/test";
import { workspaceApps } from "../server/workspace-actions";

type Binding = { accountId: string; apps: string[] };
type Profile = {
  id: string;
  name: string;
  bindings: Binding[];
  defaultAccountId?: string;
  createdAt: string;
  updatedAt: string;
};
const timestamp = "2026-01-01T00:00:00.000Z";

async function openWorkspace(page: Page) {
  await page.goto("/");
  await page
    .getByLabel("Workspace password")
    .fill("connector-browser-test-password");
  await page
    .getByRole("button", { name: "Open workspace", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: /Your accounts, connected\.|First, make this workspace yours\./,
    }),
  ).toBeVisible();
  if (await page.getByLabel("Choose a password", { exact: true }).isVisible()) {
    await page
      .getByLabel("Choose a password", { exact: true })
      .fill("connector-browser-test-password");
    await page
      .getByLabel("Repeat your password", { exact: true })
      .fill("connector-browser-test-password");
    await page
      .getByRole("button", { name: "Save password and continue" })
      .click();
  }
  await page
    .getByRole("button", { name: "Google Workspace", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Google Workspace", exact: true }),
  ).toBeVisible();
}

async function mockWorkspace(page: Page) {
  const snapshot = {
    apps: workspaceApps,
    accounts: [
      {
        id: "work-account",
        email: "work@example.com",
        name: "Work",
        apps: ["gmail", "drive", "sheets"],
        requestedApps: ["gmail", "drive", "sheets", "docs"],
        missingApps: ["docs"],
        missingPermissions: [] as { app: string; scopes: string[] }[],
        connectedAt: timestamp,
        mapsConfigured: false,
        driveDownloads: false,
        status: "connected",
      },
      {
        id: "personal-account",
        email: "personal@example.com",
        name: "Personal",
        apps: ["tasks", "docs"],
        requestedApps: ["tasks", "docs"],
        missingApps: [],
        missingPermissions: [] as { app: string; scopes: string[] }[],
        connectedAt: timestamp,
        mapsConfigured: false,
        driveDownloads: false,
        status: "connected",
      },
    ],
    profiles: [] as Profile[],
    google: {
      configured: true,
      missing: [] as string[],
      callbackUrl: "https://connector.example/api/workspace/google/callback",
    },
    mcpUrl: "https://connector.example/mcp",
  };
  const writes: { method: string; path: string; body: unknown }[] = [];
  let count = 0;
  await page.route("**/api/workspace**", async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    if (method === "GET" && path === "/api/workspace")
      return route.fulfill({ json: snapshot });
    if (method !== "GET") {
      expect(request.headers()["x-connector-request"]).toBe("1");
      writes.push({
        method,
        path,
        body: request.postData() ? request.postDataJSON() : null,
      });
    }
    if (method === "POST" && path === "/api/workspace/profiles") {
      const body = request.postDataJSON();
      const profile = {
        ...body,
        id: `agent-${++count}`,
        createdAt: timestamp,
        updatedAt: timestamp,
      } as Profile;
      snapshot.profiles.push(profile);
      return route.fulfill({
        json: { profile, apiKey: `workspace-secret-${count}` },
      });
    }
    const profileId = path.match(
      /^\/api\/workspace\/profiles\/([^/]+)(?:\/rotate-key)?$/,
    )?.[1];
    if (profileId) {
      const index = snapshot.profiles.findIndex(
        (profile) => profile.id === profileId,
      );
      if (index === -1)
        return route.fulfill({
          status: 404,
          json: { error: "Agent not found." },
        });
      if (method === "PUT") {
        snapshot.profiles[index] = {
          ...snapshot.profiles[index],
          ...request.postDataJSON(),
          defaultAccountId: request.postDataJSON().defaultAccountId,
        };
        return route.fulfill({ json: { profile: snapshot.profiles[index] } });
      }
      if (method === "POST")
        return route.fulfill({
          json: {
            profile: snapshot.profiles[index],
            apiKey: "replacement-workspace-secret",
          },
        });
      if (method === "DELETE") {
        snapshot.profiles.splice(index, 1);
        return route.fulfill({ json: { ok: true } });
      }
    }
    const mapsId = path.match(
      /^\/api\/workspace\/accounts\/([^/]+)\/maps-key$/,
    )?.[1];
    if (mapsId) {
      const account = snapshot.accounts.find(
        (account) => account.id === mapsId,
      )!;
      account.mapsConfigured = method === "PUT";
      account.apps = [
        ...account.apps.filter((app) => app !== "maps"),
        ...(account.mapsConfigured ? ["maps"] : []),
      ];
      if (method === "DELETE") {
        for (const profile of snapshot.profiles) {
          profile.bindings = profile.bindings.map(binding => binding.accountId === mapsId ? { ...binding, apps: binding.apps.filter(app => app !== "maps") } : binding).filter(binding => binding.apps.length);
          if (!profile.bindings.some(binding => binding.accountId === profile.defaultAccountId)) delete profile.defaultAccountId;
        }
      }
      return route.fulfill({ json: { account } });
    }
    const accountId = path.match(/^\/api\/workspace\/accounts\/([^/]+)$/)?.[1];
    if (accountId && method === "DELETE") {
      snapshot.accounts = snapshot.accounts.filter(account => account.id !== accountId);
      for (const profile of snapshot.profiles) {
        profile.bindings = profile.bindings.filter(binding => binding.accountId !== accountId);
        if (profile.defaultAccountId === accountId) delete profile.defaultAccountId;
      }
      return route.fulfill({ json: { ok: true } });
    }
    if (path === "/api/workspace/google/start")
      return route.fulfill({
        status: 409,
        json: {
          error: "Open Connector at its public address to sign in with Google.",
        },
      });
    return route.fulfill({
      status: 404,
      json: { error: "Unexpected Workspace route." },
    });
  });
  return { snapshot, writes };
}

test("different agents receive different Google accounts and app permissions, with keys masked and copied once", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const { snapshot, writes } = await mockWorkspace(page);
  await openWorkspace(page);
  await page.getByRole("button", { name: "Add AI agent", exact: true }).click();
  let form = page.getByRole("form", { name: "AI agent permissions" });
  await form.getByLabel("Agent name", { exact: true }).fill("Grok work");
  const work = form.getByRole("group", {
    name: "work@example.com",
    exact: true,
  });
  await expect(work.getByLabel("Google Docs", { exact: false })).toBeDisabled();
  await work.getByLabel("Gmail", { exact: true }).check();
  await work.getByLabel("Google Drive", { exact: true }).check();
  await expect(
    form.getByLabel("Default Google account for this agent"),
  ).toHaveValue("work-account");
  await form.getByRole("button", { name: "Create agent connection" }).click();
  let details = page.getByRole("region", {
    name: "Grok work connection details",
  });
  await expect(
    details.getByLabel("Agent connection key", { exact: true }),
  ).toHaveAttribute("type", "password");
  await details
    .getByRole("button", { name: "Copy Agent connection key", exact: true })
    .click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "workspace-secret-1",
  );
  await details
    .getByRole("button", {
      name: "Copy Google Workspace connector URL",
      exact: true,
    })
    .click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(
    "https://connector.example/mcp",
  );
  await details
    .getByRole("button", { name: "I’ve saved these connection details" })
    .click();
  await expect(
    page.getByLabel("Agent connection key", { exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Add AI agent", exact: true }).click();
  form = page.getByRole("form", { name: "AI agent permissions" });
  await form.getByLabel("Agent name", { exact: true }).fill("Claude personal");
  await form
    .getByRole("group", { name: "personal@example.com" })
    .getByLabel("Google Tasks", { exact: true })
    .check();
  await form.getByRole("button", { name: "Create agent connection" }).click();
  details = page.getByRole("region", {
    name: "Claude personal connection details",
  });
  await expect(
    details.getByLabel("Agent connection key", { exact: true }),
  ).toHaveAttribute("type", "password");
  expect(
    snapshot.profiles.map(({ name, bindings, defaultAccountId }) => ({
      name,
      bindings,
      defaultAccountId,
    })),
  ).toEqual([
    {
      name: "Grok work",
      bindings: [{ accountId: "work-account", apps: ["gmail", "drive"] }],
      defaultAccountId: "work-account",
    },
    {
      name: "Claude personal",
      bindings: [{ accountId: "personal-account", apps: ["tasks"] }],
      defaultAccountId: "personal-account",
    },
  ]);
  expect(writes).toHaveLength(2);
  expect(snapshot.accounts).toHaveLength(2);
  await expect(
    page.getByRole("article", { name: "Grok work access" }),
  ).toContainText("work@example.com");
  await expect(
    page.getByRole("article", { name: "Claude personal access" }),
  ).not.toContainText("work@example.com");
});

test("agent access can span accounts, change its default, and replace a lost key without reconnecting Google", async ({
  page,
}) => {
  const { snapshot, writes } = await mockWorkspace(page);
  snapshot.profiles.push({
    id: "saved-agent",
    name: "Grok",
    bindings: [{ accountId: "work-account", apps: ["sheets"] }],
    defaultAccountId: "work-account",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await openWorkspace(page);
  const agent = page.getByRole("article", { name: "Grok access", exact: true });
  await agent.getByRole("button", { name: "Edit access" }).click();
  const form = page.getByRole("form", { name: "AI agent permissions" });
  await form
    .getByRole("group", { name: "personal@example.com" })
    .getByLabel("Google Docs", { exact: true })
    .check();
  await form
    .getByLabel("Default Google account for this agent")
    .selectOption("personal-account");
  await form.getByRole("button", { name: "Save agent access" }).click();
  await expect(agent).toContainText("personal@example.com");
  await expect(
    page.getByLabel("Agent connection key", { exact: true }),
  ).toHaveCount(0);
  expect(snapshot.profiles[0].defaultAccountId).toBe("personal-account");
  expect(snapshot.profiles[0].bindings).toEqual([
    { accountId: "work-account", apps: ["sheets"] },
    { accountId: "personal-account", apps: ["docs"] },
  ]);
  await agent.getByRole("button", { name: "Replace connection key" }).click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation).toContainText(
    "previous key will stop working immediately",
  );
  expect(writes).toHaveLength(1);
  await confirmation
    .getByRole("button", { name: "Create replacement key" })
    .click();
  await expect(
    page.getByLabel("Agent connection key", { exact: true }),
  ).toHaveValue("replacement-workspace-secret");
  await expect(
    page.getByLabel("Agent connection key", { exact: true }),
  ).toHaveAttribute("type", "password");
  expect(writes.map((write) => write.path)).toEqual([
    "/api/workspace/profiles/saved-agent",
    "/api/workspace/profiles/saved-agent/rotate-key",
  ]);
  expect(snapshot.accounts.map((account) => account.id)).toEqual([
    "work-account",
    "personal-account",
  ]);
});

test("Google authorization selects apps, reports public-address problems, and Maps uses a separate masked project key", async ({
  page,
}) => {
  const { snapshot, writes } = await mockWorkspace(page);
  await openWorkspace(page);
  await page
    .getByRole("button", { name: "Connect Google account", exact: true })
    .click();
  const form = page.getByRole("form", { name: "Choose Google apps" });
  await expect(
    form.getByRole("button", { name: "Continue to Google" }),
  ).toBeDisabled();
  await form.getByLabel("Google Sheets", { exact: false }).check();
  await expect(form.getByLabel("Google Maps", { exact: false })).toBeDisabled();
  await expect(form).toContainText(
    "Personal calls, SMS, and voicemail are not available",
  );
  await form.getByRole("button", { name: "Continue to Google" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Open Connector at its public address",
  );
  await expect(form.getByRole("alert")).toBeInViewport();
  await expect(form.getByRole("alert")).toBeFocused();
  await expect(form.getByRole("link", { name: "Open public workspace", exact: true }))
    .toHaveAttribute("href", "https://connector.example/?workspace=connect");
  expect(writes[0].body).toEqual({ apps: ["sheets"] });
  await form.getByRole("button", { name: "Cancel account connection" }).click();
  const account = page.getByRole("article", {
    name: "work@example.com",
    exact: true,
  });
  await account
    .getByRole("button", { name: "Connect Maps", exact: true })
    .click();
  await expect(account).toContainText(
    "does not access your personal saved places",
  );
  await expect(
    account.getByLabel("Maps API key", { exact: true }),
  ).toHaveAttribute("type", "password");
  await account
    .getByLabel("Maps API key", { exact: true })
    .fill("private-maps-key");
  await account.getByRole("button", { name: "Save Maps key" }).click();
  await expect(
    account.getByRole("button", { name: "Manage Maps key", exact: true }),
  ).toBeVisible();
  expect(snapshot.accounts[0].mapsConfigured).toBe(true);
  expect(snapshot.accounts[1].mapsConfigured).toBe(false);
  await expect(page.getByLabel("Maps API key", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Add AI agent", exact: true }).click();
  const permissions = page.getByRole("form", { name: "AI agent permissions" });
  await expect(
    permissions
      .getByRole("group", { name: "work@example.com", exact: true })
      .getByLabel("Google Maps", { exact: true }),
  ).toBeEnabled();
  await expect(
    permissions
      .getByRole("group", { name: "personal@example.com", exact: true })
      .getByLabel("Google Maps", { exact: false }),
  ).toBeDisabled();
});

test("Google sign-in shows progress and an inline failure, then retries the selected apps without replacing an account", async ({ page, baseURL }) => {
  const { snapshot, writes } = await mockWorkspace(page);
  snapshot.google.callbackUrl = `${baseURL}/api/workspace/google/callback`;
  const accountsBefore = structuredClone(snapshot.accounts);
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const requests: unknown[] = [];
  const googleUrl = "https://accounts.google.com/o/oauth2/v2/auth?fixture=workspace-signin";
  await page.route("https://accounts.google.com/**", route => route.fulfill({
    contentType: "text/html", body: "<h1>Mock Google account chooser</h1>",
  }));
  await page.route("**/api/workspace/google/start", async route => {
    requests.push(route.request().postDataJSON());
    if (requests.length === 1) {
      await pending;
      return route.fulfill({ status: 503, json: { error: "Google sign-in could not start. Please try again." } });
    }
    return route.fulfill({ json: { url: googleUrl } });
  });
  await openWorkspace(page);
  await page.getByRole("button", { name: "Connect Google account", exact: true }).click();
  const form = page.getByRole("form", { name: "Choose Google apps" });
  await expect(form.getByRole("link", { name: "Open public workspace", exact: true })).toHaveCount(0);
  await form.getByLabel("Google Sheets", { exact: false }).check();
  await form.getByRole("button", { name: "Continue to Google" }).click();
  await expect(form.getByRole("button", { name: "Opening Google…" })).toBeDisabled();
  expect(requests).toEqual([{ apps: ["sheets"] }]);
  release();
  await expect(form.getByRole("alert")).toContainText("Google sign-in could not start");
  await expect(form.getByRole("alert")).toBeInViewport();
  await expect(form.getByRole("alert")).toBeFocused();
  await expect(form.getByLabel("Google Sheets", { exact: false })).toBeChecked();
  await form.getByRole("button", { name: "Continue to Google" }).click();
  await expect(page).toHaveURL(googleUrl);
  expect(requests).toEqual([{ apps: ["sheets"] }, { apps: ["sheets"] }]);
  expect(writes).toEqual([]);
  expect(snapshot.accounts).toEqual(accountsBefore);
});

test("Calendar consent and agent access are separate for each Google account", async ({ page }) => {
  const { snapshot, writes } = await mockWorkspace(page);
  const [work, personal] = snapshot.accounts;
  personal.apps.push("calendar");
  personal.requestedApps.push("calendar");
  snapshot.profiles.push({
    id: "scheduler",
    name: "Scheduler",
    bindings: [{ accountId: work.id, apps: ["sheets"] }],
    defaultAccountId: work.id,
    createdAt: timestamp,
    updatedAt: timestamp,
  }, {
    id: "personal-agent",
    name: "Personal",
    bindings: [{ accountId: personal.id, apps: ["tasks", "calendar"] }],
    defaultAccountId: personal.id,
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const profilesBefore = structuredClone(snapshot.profiles);
  const personalBefore = structuredClone(personal);
  await openWorkspace(page);
  const agent = page.getByRole("article", { name: "Scheduler access" });
  const permissions = page.getByRole("form", { name: "AI agent permissions" });
  const workCalendar = permissions.getByRole("group", { name: work.email }).getByLabel("Google Calendar");
  const personalCalendar = permissions.getByRole("group", { name: personal.email }).getByLabel("Google Calendar");
  await agent.getByRole("button", { name: "Edit access" }).click();
  await expect(workCalendar).toBeDisabled();
  await expect(personalCalendar).toBeEnabled();
  await expect(personalCalendar).not.toBeChecked();
  await permissions.getByRole("button", { name: "Cancel agent setup" }).click();

  const account = page.getByRole("article", { name: work.email });
  await account.getByRole("button", { name: "Change connected apps" }).click();
  const chooser = page.getByRole("form", { name: "Choose Google apps" });
  const calendar = chooser.getByLabel("Google Calendar", { exact: true });
  await expect(calendar).not.toBeChecked();
  await expect(chooser.getByLabel("Gmail")).toBeChecked();
  await expect(chooser.getByLabel("Gmail")).toBeDisabled();
  await chooser.getByText("View requested Google permissions").click();
  await expect(chooser.getByText(/googleapis\.com\/auth\/calendar\./)).toHaveCount(0);
  await calendar.check();
  await expect(chooser.getByLabel("Google Meet", { exact: true })).not.toBeChecked();
  await expect(chooser.getByRole("link", { name: "Google Calendar API" })).toBeVisible();
  for (const scope of ["calendar.events", "calendar.events.freebusy"]) {
    await expect(chooser.getByText(`https://www.googleapis.com/auth/${scope}`, { exact: true })).toBeVisible();
  }
  await chooser.getByRole("button", { name: "Continue to Google" }).click();
  await expect(chooser.getByRole("alert")).toBeVisible();
  expect(writes).toEqual([{
    method: "POST", path: "/api/workspace/google/start",
    body: { accountId: work.id, apps: [...work.requestedApps, "calendar"] },
  }]);
  expect(snapshot.profiles).toEqual(profilesBefore);

  // Simulate returning after Google approved Calendar for the work account.
  work.apps.push("calendar");
  work.requestedApps.push("calendar");
  await page.reload();
  await page.getByRole("button", { name: "Google Workspace", exact: true }).click();
  await expect(account).toContainText("Google Calendar");
  await expect(agent).not.toContainText("Google Calendar");
  await agent.getByRole("button", { name: "Edit access" }).click();
  await expect(workCalendar).not.toBeChecked();
  await workCalendar.check();
  await expect(personalCalendar).not.toBeChecked();
  await permissions.getByRole("button", { name: "Save agent access" }).click();
  await expect(agent).toContainText("Google Sheets, Google Calendar");
  expect(writes.slice(1)).toEqual([{
    method: "PUT", path: "/api/workspace/profiles/scheduler",
    body: {
      name: "Scheduler", defaultAccountId: work.id,
      bindings: [{ accountId: work.id, apps: ["sheets", "calendar"] }],
    },
  }]);
  expect(snapshot.profiles[1]).toEqual(profilesBefore[1]);
  expect(personal).toEqual(personalBefore);
});

test("existing Drive accounts can approve downloads without replacing their account or agent access", async ({ page }) => {
  const { snapshot, writes } = await mockWorkspace(page);
  snapshot.profiles.push({
    id: "existing-agent",
    name: "Brand kit reader",
    bindings: [{ accountId: "work-account", apps: ["drive", "gmail"] }],
    defaultAccountId: "work-account",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const originalAccounts = structuredClone(snapshot.accounts);
  const originalProfiles = structuredClone(snapshot.profiles);
  await openWorkspace(page);
  const account = page.getByRole("article", { name: "work@example.com", exact: true });
  await expect(account).toContainText("Drive file downloads need permission to read existing files");
  await expect(page.getByRole("article", { name: "personal@example.com", exact: true })).not.toContainText("Drive file downloads need permission");
  await account.getByRole("button", { name: "Change connected apps" }).click();
  const form = page.getByRole("form", { name: "Choose Google apps" });
  for (const name of ["Google Drive", "Gmail", "Google Sheets", "Google Docs"]) {
    await expect(form.getByLabel(name, { exact: false })).toBeChecked();
  }
  await form.getByText("View requested Google permissions", { exact: true }).click();
  await expect(form.getByText("https://www.googleapis.com/auth/drive.readonly", { exact: true })).toBeVisible();
  await form.getByRole("button", { name: "Continue to Google" }).click();
  await expect(page.getByRole("alert")).toContainText("Open Connector at its public address");
  expect(writes).toEqual([{
    method: "POST",
    path: "/api/workspace/google/start",
    body: { accountId: "work-account", apps: ["gmail", "drive", "sheets", "docs"] },
  }]);
  expect(snapshot.accounts).toEqual(originalAccounts);
  expect(snapshot.profiles).toEqual(originalProfiles);
  snapshot.accounts[0].driveDownloads = true;
  await page.reload();
  await page.getByRole("button", { name: "Google Workspace", exact: true }).click();
  await expect(account).toContainText("Google Drive");
  await expect(account).not.toContainText("Drive file downloads need permission");
  await expect(page.getByRole("article", { name: "Brand kit reader access", exact: true })).toBeVisible();
});

test("expanded Google permissions explain reauthorization while preserving accounts and agent access", async ({ page }) => {
  const { snapshot, writes } = await mockWorkspace(page);
  snapshot.accounts[0].missingPermissions = [
    { app: "drive", scopes: ["https://www.googleapis.com/auth/drive"] },
    { app: "gmail", scopes: ["https://mail.google.com/"] },
  ];
  snapshot.profiles.push({
    id: "existing-agent",
    name: "Business access",
    bindings: [{ accountId: "work-account", apps: ["drive", "gmail", "sheets"] }],
    defaultAccountId: "work-account",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const originalAccounts = structuredClone(snapshot.accounts);
  const originalProfiles = structuredClone(snapshot.profiles);
  await openWorkspace(page);
  const account = page.getByRole("article", { name: "work@example.com", exact: true });
  const banner = account.getByRole("status");
  await expect(banner).toContainText("Additional Google permissions needed");
  await expect(banner).toContainText("Google Drive, Gmail");
  await expect(banner).toContainText("Your connected accounts and agent keys stay saved");
  await expect(account).not.toContainText("Drive file downloads need permission");
  await expect(page.getByRole("article", { name: "personal@example.com", exact: true })).not.toContainText("Additional Google permissions needed");
  await account.getByRole("button", { name: "Change connected apps" }).click();
  const form = page.getByRole("form", { name: "Choose Google apps" });
  for (const name of ["Google Drive", "Gmail", "Google Sheets", "Google Docs"]) {
    await expect(form.getByLabel(name, { exact: false })).toBeChecked();
  }
  await form.getByRole("button", { name: "Continue to Google" }).click();
  await expect(page.getByRole("alert")).toContainText("Open Connector at its public address");
  expect(writes).toEqual([{
    method: "POST",
    path: "/api/workspace/google/start",
    body: { accountId: "work-account", apps: ["gmail", "drive", "sheets", "docs"] },
  }]);
  expect(snapshot.accounts).toEqual(originalAccounts);
  expect(snapshot.profiles).toEqual(originalProfiles);
  snapshot.accounts[0].missingPermissions = [];
  snapshot.accounts[0].driveDownloads = true;
  await page.reload();
  await page.getByRole("button", { name: "Google Workspace", exact: true }).click();
  await expect(account).not.toContainText("Additional Google permissions needed");
  await expect(page.getByRole("article", { name: "Business access access", exact: true })).toBeVisible();
});

test("Workspace account selection and agent permissions fit a narrow screen", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 850 });
  const { snapshot } = await mockWorkspace(page);
  snapshot.accounts[0].email =
    "a-long-google-workspace-address@example-company.com";
  await openWorkspace(page);
  await page.getByRole("button", { name: "Add AI agent", exact: true }).click();
  const form = page.getByRole("form", { name: "AI agent permissions" });
  await form.getByLabel("Agent name", { exact: true }).fill("Grok on my phone");
  await form
    .getByRole("group", { name: snapshot.accounts[0].email, exact: true })
    .getByLabel("Google Sheets", { exact: true })
    .check();
  await expect(
    form.getByRole("button", { name: "Create agent connection" }),
  ).toBeEnabled();
  await page.screenshot({
    path: "test-results/workspace-mobile.png",
    fullPage: true,
  });
  const overflow = await page.evaluate(() =>
    [...document.querySelectorAll("body *")]
      .filter((element) => element.getBoundingClientRect().right > innerWidth)
      .map((element) => ({
        tag: element.tagName,
        className: element.className,
        right: element.getBoundingClientRect().right,
      })),
  );
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
    JSON.stringify(overflow),
  ).toBeLessThanOrEqual(375);
});

test("an agent can require an explicit Google account without resetting that choice when permissions change", async ({
  page,
}) => {
  const { snapshot, writes } = await mockWorkspace(page);
  snapshot.profiles.push({
    id: "choose-account",
    name: "Choose each time",
    bindings: [
      { accountId: "work-account", apps: ["sheets"] },
      { accountId: "personal-account", apps: ["tasks"] },
    ],
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await openWorkspace(page);
  await page
    .getByRole("article", { name: "Choose each time access", exact: true })
    .getByRole("button", { name: "Edit access" })
    .click();
  const form = page.getByRole("form", { name: "AI agent permissions" });
  await expect(
    form.getByLabel("Default Google account for this agent"),
  ).toHaveValue("");
  await form
    .getByRole("group", { name: "work@example.com", exact: true })
    .getByLabel("Gmail", { exact: true })
    .check();
  await expect(
    form.getByLabel("Default Google account for this agent"),
  ).toHaveValue("");
  await form.getByRole("button", { name: "Save agent access" }).click();
  await expect(form).toHaveCount(0);
  expect(writes[0].body).not.toHaveProperty("defaultAccountId");
  expect(snapshot.profiles[0].defaultAccountId).toBeUndefined();
});

test("resetting one Google account requires confirmation and lets it start again without removing another account", async ({ page }) => {
  const { snapshot, writes } = await mockWorkspace(page);
  snapshot.accounts[0].mapsConfigured = true;
  snapshot.accounts[0].apps.push("maps");
  snapshot.profiles.push({ id: "saved-agent", name: "Grok", bindings: [{ accountId: "work-account", apps: ["sheets", "maps"] }, { accountId: "personal-account", apps: ["tasks"] }], defaultAccountId: "work-account", createdAt: timestamp, updatedAt: timestamp });
  await openWorkspace(page);
  const account = page.getByRole("article", { name: "work@example.com", exact: true });
  await account.getByRole("button", { name: "Disable and reset account", exact: true }).click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation).toContainText("saved sign-in tokens, Maps key, and all agent permissions");
  await expect(confirmation).toContainText("Unfinished Google sign-ins will be cancelled");
  expect(writes).toHaveLength(0);
  await confirmation.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(account).toBeVisible();
  await account.getByRole("button", { name: "Disable and reset account", exact: true }).click();
  await confirmation.getByRole("button", { name: "Confirm disable and reset account", exact: true }).click();
  await expect(account).toHaveCount(0);
  await expect(page.getByRole("article", { name: "personal@example.com", exact: true })).toBeVisible();
  expect(snapshot.profiles[0].bindings).toEqual([{ accountId: "personal-account", apps: ["tasks"] }]);
  expect(snapshot.profiles[0].defaultAccountId).toBeUndefined();
  expect(writes).toEqual([{ method: "DELETE", path: "/api/workspace/accounts/work-account", body: null }]);
  await page.getByRole("button", { name: "Connect Google account", exact: true }).click();
  const form = page.getByRole("form", { name: "Choose Google apps" });
  await expect(form.getByLabel("Google Sheets", { exact: false })).not.toBeChecked();
  await expect(form.getByRole("button", { name: "Continue to Google" })).toBeDisabled();
});

test("Maps can be disabled and reset independently and needs agent access assigned again", async ({ page }) => {
  const { snapshot, writes } = await mockWorkspace(page);
  snapshot.accounts[0].mapsConfigured = true;
  snapshot.accounts[0].apps.push("maps");
  snapshot.profiles.push({ id: "saved-agent", name: "Grok", bindings: [{ accountId: "work-account", apps: ["sheets", "maps"] }], defaultAccountId: "work-account", createdAt: timestamp, updatedAt: timestamp });
  await openWorkspace(page);
  const account = page.getByRole("article", { name: "work@example.com", exact: true });
  await account.getByRole("button", { name: "Manage Maps key", exact: true }).click();
  await account.getByRole("button", { name: "Disable and reset Maps", exact: true }).click();
  const confirmation = page.getByRole("alertdialog");
  await expect(confirmation).toContainText("saved Maps key and every agent’s Maps access");
  expect(writes).toHaveLength(0);
  await confirmation.getByRole("button", { name: "Confirm disable and reset Maps", exact: true }).click();
  await expect(account.getByRole("button", { name: "Connect Maps", exact: true })).toBeVisible();
  await expect(account).toContainText("Google Sheets");
  expect(snapshot.profiles[0].bindings).toEqual([{ accountId: "work-account", apps: ["sheets"] }]);
  expect(snapshot.accounts).toHaveLength(2);
  expect(writes).toEqual([{ method: "DELETE", path: "/api/workspace/accounts/work-account/maps-key", body: null }]);
});

test("shared Google setup reset warns about every account and opens clean setup fields", async ({ page }) => {
  const { snapshot } = await mockWorkspace(page);
  let resets = 0;
  await page.route("**/api/connections/google-workspace/reset", async route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { provider: { id: "google-workspace", name: "Google Workspace" }, affectedProviders: [{ id: "youtube", name: "YouTube" }, { id: "google-ads", name: "Google Ads" }, { id: "google-workspace", name: "Google Workspace" }], clearsGoogleWorkspace: true, pendingJobs: 0 } });
    expect(route.request().postDataJSON()).toEqual({ confirmed: true });
    resets++;
    snapshot.accounts = [];
    snapshot.google.configured = false;
    snapshot.google.missing = ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"];
    return route.fulfill({ json: { ok: true } });
  });
  await openWorkspace(page);
  await page.getByRole("button", { name: "Manage Google setup", exact: true }).click();
  await page.getByLabel("Google client ID", { exact: true }).fill("wrong-unsaved-client");
  await page.getByLabel("Google client secret", { exact: true }).fill("wrong-unsaved-secret");
  await page.getByRole("button", { name: "Disable and reset Google setup", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Google Workspace — all connected Google accounts and app access");
  await expect(dialog).toContainText("YouTube");
  await expect(dialog).toContainText("Google Ads");
  expect(resets).toBe(0);
  await dialog.getByRole("button", { name: "Disable and reset", exact: true }).click();
  await expect(dialog).toContainText("Reset complete");
  await dialog.getByRole("button", { name: "Set up again", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("Google client ID", { exact: true })).toHaveValue("");
  await expect(page.getByLabel("Google client secret", { exact: true })).toHaveValue("");
  await expect(page.getByText("No Google accounts connected yet.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Connect Google account", exact: true })).toBeDisabled();
  expect(resets).toBe(1);
});
