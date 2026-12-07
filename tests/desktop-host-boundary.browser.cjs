const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium, webkit } = require("playwright");
const { version: integrationVersion } = require("../custom_components/nikas_climate/manifest.json");
const { ui_version: uiVersion } = require("../.nikas-ui-standard.json");

const frontend = path.resolve(__dirname, "../custom_components/nikas_climate/frontend");

(async () => {
  const browserType = process.env.CLIMATE_BROWSER === "webkit" ? webkit : chromium;
  const browser = await browserType.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 2048, height: 1093 } });
    await page.route("http://panel.test/**", (route) => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === "/") {
        return route.fulfill({
          contentType: "text/html",
          body: `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
            <style>
              html,body{width:100%;height:100%;margin:0;--paper-font-body1_-_font-family:"DejaVu Sans",sans-serif;--card-background-color:#fff;--primary-text-color:#222;--secondary-text-color:#555}
              .ha-sidebar{position:fixed;inset:0 auto 0 0;width:371px}
              .ha-panel-host{position:fixed;inset:0 0 0 371px;overflow:hidden}
            </style>
            <aside class="ha-sidebar"></aside>
            <main class="ha-panel-host"><nikas-climate-panel></nikas-climate-panel></main>
            <script type="module" src="/nikas_climate_panel/nikas-climate-production.js"></script>`,
        });
      }
      const file = path.join(frontend, pathname.replace("/nikas_climate_panel/", ""));
      return fs.existsSync(file)
        ? route.fulfill({ path: file })
        : route.fulfill({ status: 404, body: "" });
    });

    await page.goto("http://panel.test/");
    await page.waitForFunction(() => customElements.get("nikas-climate-panel"));
    await page.evaluate((integrationVersion) => {
      const panel = document.querySelector("nikas-climate-panel");
      panel.panel = { config: { integration_version: integrationVersion } };
      panel._entityRegistry = [];
      panel._areaRegistry = [];
      panel._labelRegistry = [];
      panel.ensureRegistries = async () => {};
      panel.ensureHistory = async () => {};
      panel.hass = {
        states: {
          "climate.living": {
            entity_id: "climate.living",
            state: "off",
            attributes: { friendly_name: "Кондиционер в зале", temperature: 23, current_temperature: 27 },
          },
          "sensor.sensor_th_zb_11_temperature": {
            entity_id: "sensor.sensor_th_zb_11_temperature",
            state: "23.8",
            attributes: { device_class: "temperature" },
          },
        },
        callService: async () => {},
        callWS: async () => [],
        callApi: async () => [],
      };
    }, integrationVersion);
    await page.waitForFunction(() => document.querySelector("nikas-climate-panel")?.shadowRoot?.querySelector(".shell"));

    const readGeometry = () => page.evaluate(() => {
      const panel = document.querySelector("nikas-climate-panel");
      const host = document.querySelector(".ha-panel-host");
      const root = panel.shadowRoot;
      const rect = (element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, width: box.width, height: box.height };
      };
      return {
        host: rect(host),
        panel: rect(panel),
        shell: rect(root.querySelector(".shell")),
        header: rect(root.querySelector(".app-header")),
        bottomNav: rect(root.querySelector(".bottom-nav")),
        content: rect(root.querySelector(".content")),
      };
    });

    const verify = (geometry, label) => {
      assert.deepEqual(geometry.panel, geometry.host, `${label}: panel must use the Home Assistant content box`);
      assert.deepEqual(geometry.shell, geometry.host, `${label}: shell must stay inside the Home Assistant content box`);
      assert.equal(geometry.header.left, geometry.host.left, `${label}: header must not sit under HA sidebar`);
      assert.equal(geometry.bottomNav.left, geometry.host.left, `${label}: bottom navigation must not sit under HA sidebar`);
      const contentWidth = Math.min(geometry.host.width, 1280);
      const contentLeft = geometry.host.left + (geometry.host.width - contentWidth) / 2;
      assert.equal(geometry.content.width, contentWidth, `${label}: content must respect its 1280 px maximum`);
      assert.equal(geometry.content.left, contentLeft, `${label}: content must be centered in the HA host`);
    };

    const expanded = await readGeometry();
    verify(expanded, "Expanded sidebar");
    assert.equal(expanded.host.left, 371, "Desktop fixture must retain the measured 371 px sidebar");

    await page.evaluate(() => { document.querySelector(".ha-panel-host").style.left = "0"; });
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    const collapsed = await readGeometry();
    verify(collapsed, "Collapsed sidebar");
    assert.equal(collapsed.host.left, 0, "Collapsed sidebar must release the complete browser width");

    for (const [width, height] of [[320,568], [359,700], [360,800], [390,844], [430,932], [932,430], [768,1024], [1440,900]]) {
      await page.setViewportSize({ width, height });
      const header = await page.evaluate(() => {
        const root = document.querySelector("nikas-climate-panel").shadowRoot;
        const title = root.querySelector(".header-title");
        const label = root.getElementById("header-version");
        const titleBox = title.getBoundingClientRect();
        const center = (box) => (box.left + box.right) / 2;
        const range = document.createRange();
        function fits(node) {
          range.selectNodeContents(node);
          const box = range.getBoundingClientRect();
          return box.left >= titleBox.left - 1 && box.right <= titleBox.right + 1 && range.getClientRects().length === 1;
        }
        return {
          height: titleBox.height,
          centerDelta: center(titleBox) - center(root.querySelector(".app-header").getBoundingClientRect()),
          titleFits: fits(title.querySelector("strong")),
          versionFits: fits(label),
          version: label.textContent,
          versionFont: parseFloat(getComputedStyle(label).fontSize),
          titleFont: parseFloat(getComputedStyle(title.querySelector("strong")).fontSize),
        };
      });
      assert.equal(header.height, 52);
      assert.ok(Math.abs(header.centerDelta) < 1);
      assert.ok(header.titleFits && header.versionFits, `Header must fit at ${width}px: ${JSON.stringify(header)}`);
      assert.equal(header.version, `UI v${uiVersion} / ${integrationVersion}`);
      assert.equal(header.titleFont, width < 360 ? 20 : 22);
      const expectedFont = Math.min(14, Math.max(11, 11 + (width - 320) * 3 / 110));
      assert.ok(Math.abs(header.versionFont - expectedFont) < 0.02);
    }

    const updates = await page.evaluate(() => {
      const panel = document.querySelector("nikas-climate-panel");
      const label = panel.shadowRoot.getElementById("header-version");
      const originalPanel = panel._panel;
      panel.panel = { config: {} };
      const missing = label.textContent;
      panel.panel = { config: { integration_version: "0.0.1-beta123" } };
      const different = label.textContent;
      panel.panel = originalPanel;
      panel.hass = { ...panel._hass, themes: { darkMode: false } };
      const refresh = panel.shadowRoot.getElementById("refresh");
      const color = getComputedStyle(refresh).color;
      const lightBackground = getComputedStyle(refresh).backgroundColor;
      panel.hass = { ...panel._hass, themes: { darkMode: true } };
      return { missing, different, color, lightBackground,
        restored: label.textContent,
        sameNode: label === panel.shadowRoot.getElementById("header-version"),
        sameRefresh: refresh === panel.shadowRoot.getElementById("refresh"),
      };
    });
    assert.deepEqual(updates, {
      missing: `UI v${uiVersion} / —`, different: `UI v${uiVersion} / 0.0.1-beta123`,
      color: "rgb(0, 0, 0)", lightBackground: "rgb(255, 255, 255)",
      restored: `UI v${uiVersion} / ${integrationVersion}`, sameNode: true, sameRefresh: true,
    });
    await page.waitForFunction(() => {
      const refresh = document.querySelector("nikas-climate-panel").shadowRoot.getElementById("refresh");
      return getComputedStyle(refresh).color === "rgb(255, 255, 255)" && getComputedStyle(refresh).backgroundColor !== "rgb(255, 255, 255)";
    });

    console.log(`PASS Climate header versions and theme refresh in ${browserType.name()} at 8 panel sizes`);
    console.log("PASS Climate desktop HA host boundary with expanded and collapsed sidebars");
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
