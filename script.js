const express = require('express');
const puppeteer = require('puppeteer');
const fs = require('fs');
const path = require('path');
const dotenv = require('dotenv');

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const DATA_PATH = path.join(__dirname, 'ScrapedData.json');
const TARGET_URL = 'https://alumni.uohyd.ac.in/members';
const LOGIN_URL = 'https://alumni.uohyd.ac.in/login?source=portfolio';

const SELECTORS = {
  emailInput: '#email, input[type="email"]',
  passwordInput: '#passwordLogin, input[type="password"]',
  classCards: [
    '[ng-click*="select_in_level"]',
    '[data-ng-click*="select_in_level"]',
    '[ng-click*="select_in"]',
    'button[ng-click*="select"]',
    'a[ng-click*="select"]',
    'div[ng-click*="select"]'
  ],
  branchCards: [
    '[ng-click*="count_obj2.key"]',
    '[data-ng-click*="count_obj2.key"]',
    '[ng-click*="count_obj2"]'
  ],
  memberCards: [
    '.maximize-width.border-box.padding-12',
    '.border-box.padding-12',
    '.link-detail'
  ]
};

let scrapeState = {
  running: false,
  startedAt: null,
  lastRunAt: null,
  total: 0,
  dataVersion: 0,
  dataUpdatedAt: null,
  classesProcessed: 0,
  classesTotal: 0,
  branchesProcessed: 0,
  branchesTotal: 0,
  message: 'Idle',
  logs: []
};

app.use(express.json({ limit: '1mb' }));
app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

app.get('/status', (req, res) => {
  res.json(scrapeState);
});

app.get('/data', (req, res) => {
  try {
    const data = readStoredData();
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: `Unable to load data: ${error.message}` });
  }
});

app.post('/scrape', async (req, res) => {
  const email = req.body?.email || process.env.ALUMNI_EMAIL || process.env.EMAIL;
  const password = req.body?.password || process.env.ALUMNI_PASSWORD || process.env.PASSWORD;

  if (!email || !password) {
    return res.status(400).json({
      success: false,
      error: 'Credentials missing. Add ALUMNI_EMAIL/ALUMNI_PASSWORD in .env or send email/password in request body.'
    });
  }

  if (scrapeState.running) {
    return res.status(409).json({ success: false, error: 'Scrape is already running. Please wait.' });
  }

  try {
    resetStateForRun('Scraping started...');
    writeDataSnapshot([]);
    let lastPersistAt = 0;
    const persistLiveData = (snapshot, force = false) => {
      const now = Date.now();
      if (!force && now - lastPersistAt < 1000) {
        return;
      }
      lastPersistAt = now;
      writeDataSnapshot(snapshot);
    };

    const data = await scrapeAlumniData(
      email,
      password,
      (progress) => updateProgress(progress),
      (snapshot, force) => persistLiveData(snapshot, force)
    );
    persistLiveData(data, true);

    scrapeState = {
      ...scrapeState,
      running: false,
      lastRunAt: new Date().toISOString(),
      total: data.length,
      message: `Completed successfully with ${data.length} records`
    };
    appendLog(scrapeState.message);

    return res.json({ success: true, count: data.length, data });
  } catch (error) {
    scrapeState = {
      ...scrapeState,
      running: false,
      message: `Failed: ${error.message}`
    };
    appendLog(`ERROR: ${error.message}`);
    return res.status(500).json({ success: false, error: error.message });
  }
});

app.use((error, req, res, next) => {
  if (error instanceof SyntaxError && error.status === 400 && 'body' in error) {
    return res.status(400).json({ success: false, error: 'Invalid JSON payload.' });
  }
  return next(error);
});

function resetStateForRun(message) {
  scrapeState = {
    running: true,
    startedAt: new Date().toISOString(),
    lastRunAt: scrapeState.lastRunAt,
    total: 0,
    dataVersion: scrapeState.dataVersion,
    dataUpdatedAt: scrapeState.dataUpdatedAt,
    classesProcessed: 0,
    classesTotal: 0,
    branchesProcessed: 0,
    branchesTotal: 0,
    message,
    logs: []
  };
  appendLog(message);
}

function appendLog(message) {
  const time = new Date().toLocaleTimeString();
  scrapeState.logs = [`[${time}] ${message}`, ...scrapeState.logs].slice(0, 80);
}

function updateProgress(progress) {
  scrapeState = {
    ...scrapeState,
    ...progress,
    message: progress.message || scrapeState.message
  };
  if (progress.message) {
    appendLog(progress.message);
  }
}

function readStoredData() {
  if (!fs.existsSync(DATA_PATH)) {
    return [];
  }

  const raw = fs.readFileSync(DATA_PATH, 'utf8').trim();
  if (!raw) {
    return [];
  }

  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    throw new Error('Stored data is not an array.');
  }

  return parsed;
}

function writeDataSnapshot(data) {
  fs.writeFileSync(DATA_PATH, JSON.stringify(data, null, 2));
  scrapeState = {
    ...scrapeState,
    total: data.length,
    dataVersion: (scrapeState.dataVersion || 0) + 1,
    dataUpdatedAt: new Date().toISOString()
  };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function cleanField(value) {
  return String(value || '').replace(/\s+/g, ' ').trim();
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function sanitizeName(rawName, location = '') {
  let name = cleanField(rawName);
  const cleanedLocation = cleanField(location);

  // Remove noisy auth tags shown in some profile cards.
  name = name.replace(/\bunauthenticated\s+user\b/gi, '');
  name = name.replace(/\bauthenticated\s+user\b/gi, '');

  // Remove embedded location text if it got concatenated into the name field.
  if (cleanedLocation) {
    const locationPattern = new RegExp(escapeRegExp(cleanedLocation), 'gi');
    name = name.replace(locationPattern, '');
  }

  // Fallback: remove trailing location-like tail such as "Hyderabad, Telangana".
  name = name.replace(/\s+[A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*)*,\s*[A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*)*$/g, '');

  name = cleanField(name);
  return name || 'Unknown';
}

function normalizeRecord(member, branch, passedOutYear, degree) {
  const location = cleanField(member.location || 'Unknown') || 'Unknown';
  const name = sanitizeName(member.name || 'Unknown', location);

  return {
    name,
    branch: cleanField(branch || 'Unknown') || 'Unknown',
    passedOutYear: cleanField((passedOutYear || 'Unknown').toString()) || 'Unknown',
    degree: cleanField(degree || 'Unknown') || 'Unknown',
    location
  };
}

async function safeClick(page, selectors) {
  for (const selector of selectors) {
    const handle = await page.$(selector);
    if (handle) {
      await handle.click();
      return true;
    }
  }
  return false;
}

async function waitForOne(page, selectors, timeout = 30000) {
  for (const selector of selectors) {
    try {
      await page.waitForSelector(selector, { timeout });
      return selector;
    } catch (_) {
      // try next selector
    }
  }
  return null;
}

async function clickByText(page, patterns) {
  return page.evaluate((texts) => {
    const nodes = [...document.querySelectorAll('a, button, div, span')];
    const candidate = nodes.find((el) => {
      const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
      return texts.some((t) => text.toLowerCase().includes(t.toLowerCase()));
    });
    if (!candidate) {
      return false;
    }
    candidate.click();
    return true;
  }, patterns);
}

async function getLoginStatus(page) {
  return page.evaluate(() => {
    const root = (window.data && window.data.data) || (window._appData && window._appData.data) || null;
    if (!root) {
      return null;
    }
    return typeof root.loginStatus === 'number' ? root.loginStatus : null;
  }).catch(() => null);
}

async function navigateToYearbook(page) {
  const clicked = await page.evaluate(() => {
    const anchors = [...document.querySelectorAll('a[href], a[ng-href], button, div[ng-click], span')];
    const target = anchors.find((el) => {
      const href = (el.getAttribute('href') || el.getAttribute('ng-href') || '').toLowerCase();
      const text = (el.textContent || '').toLowerCase();
      return href.includes('members')
        || text.includes('yearbook')
        || text.includes('view yearbook')
        || text.includes('batchmates');
    });
    if (target) {
      target.click();
      return true;
    }
    return false;
  });

  if (clicked) {
    await sleep(1800);
  } else {
    await page.goto(TARGET_URL, { waitUntil: 'networkidle2' }).catch(() => null);
    await sleep(1200);
  }
}

async function autoExpandMembers(page) {
  for (let step = 0; step < 18; step += 1) {
    await page.evaluate(() => {
      window.scrollTo(0, document.body.scrollHeight);
    });
    await sleep(500);

    const expanded = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('button, a, div')];
      const candidate = nodes.find((el) => /load more|show more|view more/i.test((el.textContent || '').trim()));
      if (candidate && !candidate.disabled && candidate.offsetParent !== null) {
        candidate.click();
        return true;
      }
      return false;
    });

    if (!expanded) {
      break;
    }

    await sleep(800);
  }

  await page.evaluate(() => window.scrollTo(0, 0));
}

async function collectBranchCards(page, selectors) {
  return page.evaluate((selectorList) => {
    let activeSelector = '';
    for (const selector of selectorList) {
      if (document.querySelector(selector)) {
        activeSelector = selector;
        break;
      }
    }
    if (!activeSelector) {
      return [];
    }

    const cards = [...document.querySelectorAll(activeSelector)];
    return cards.map((el, idx) => {
      const branchText = (el.querySelector('span')?.textContent || el.textContent || '').trim();
      let degree = 'Unknown';
      let cursor = el;

      for (let guard = 0; guard < 8 && cursor; guard += 1) {
        let sibling = cursor.previousElementSibling;
        while (sibling) {
          const text = (sibling.textContent || '').trim();
          if (text && text.length > 2 && text.length < 120) {
            degree = text;
            break;
          }
          sibling = sibling.previousElementSibling;
        }
        if (degree !== 'Unknown') {
          break;
        }
        cursor = cursor.parentElement;
      }

      return {
        idx,
        selector: activeSelector,
        branchName: branchText || `Branch ${idx + 1}`,
        degree
      };
    });
  }, selectors);
}

async function collectCardsBySelectors(page, selectors, kind) {
  const found = [];
  const seenText = new Set();

  for (const selector of selectors) {
    const items = await page.$$eval(selector, (nodes, selectedSelector, selectedKind) => {
      return nodes.map((el, idx) => {
        const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
        const rect = el.getBoundingClientRect();
        const visible = rect.width > 0 && rect.height > 0;
        const looksLikeClass = /(class|batch|year|19\d{2}|20\d{2})/i.test(text);
        const keep = selectedKind === 'class' ? looksLikeClass : text.length > 0;
        return {
          selector: selectedSelector,
          index: idx,
          text,
          visible,
          keep
        };
      });
    }, selector, kind).catch(() => []);

    for (const item of items) {
      if (!item.visible || !item.keep || !item.text) {
        continue;
      }
      const key = item.text.toLowerCase();
      if (seenText.has(key)) {
        continue;
      }
      seenText.add(key);
      found.push(item);
    }
  }

  if (kind === 'class' && found.length === 0) {
    const fallback = await page.evaluate(() => {
      const nodes = [...document.querySelectorAll('a, button, div')];
      const results = [];
      nodes.forEach((el, idx) => {
        const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
        if (/class of\s*(19|20)\d{2}/i.test(text)) {
          results.push({
            selector: '__text_fallback__',
            index: idx,
            text,
            visible: true,
            keep: true
          });
        }
      });
      return results;
    });
    found.push(...fallback);
  }

  return found;
}

async function clickCard(page, cardMeta) {
  if (cardMeta.selector === '__text_fallback__') {
    return page.evaluate((text) => {
      const nodes = [...document.querySelectorAll('a, button, div')];
      const target = nodes.find((el) => ((el.textContent || '').replace(/\s+/g, ' ').trim()) === text);
      if (!target) {
        return false;
      }
      target.click();
      return true;
    }, cardMeta.text);
  }

  const nodes = await page.$$(cardMeta.selector);
  const node = nodes[cardMeta.index];
  if (!node) {
    return false;
  }
  await node.click();
  return true;
}

async function loginIfNeeded(page, email, password) {
  let classCards = await collectCardsBySelectors(page, SELECTORS.classCards, 'class');
  if (classCards.length > 0) {
    return;
  }

  let loginStatus = await getLoginStatus(page);
  if (loginStatus === 1) {
    await page.goto(TARGET_URL, { waitUntil: 'networkidle2' }).catch(() => null);
    return;
  }

  // Strategy 1: form on current page
  let emailSelector = await waitForOne(page, [SELECTORS.emailInput], 6000);

  // Strategy 2: open login UI from homepage
  if (!emailSelector) {
    await clickByText(page, ['sign up / login', 'sign up/login', 'login', 'get started']);
    await sleep(1800);
    emailSelector = await waitForOne(page, [SELECTORS.emailInput], 8000);
  }

  // Strategy 3: force login route
  if (!emailSelector) {
    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' }).catch(() => null);
    await sleep(1200);
    emailSelector = await waitForOne(page, [SELECTORS.emailInput], 12000);
  }

  if (!emailSelector) {
    throw new Error('Unable to open login form (email input not found).');
  }

  await page.click(SELECTORS.emailInput, { clickCount: 3 }).catch(() => null);
  await page.keyboard.press('Backspace').catch(() => null);
  await page.type(SELECTORS.emailInput, email, { delay: 60 });
  await safeClick(page, ['#emailBtn', 'button[type="submit"]']);

  const passwordSelector = await waitForOne(page, [SELECTORS.passwordInput], 30000);
  if (!passwordSelector) {
    throw new Error('Password input not found after submitting email.');
  }

  await sleep(1200);
  await page.click(SELECTORS.passwordInput, { clickCount: 3 }).catch(() => null);
  await page.keyboard.press('Backspace').catch(() => null);
  await page.type(SELECTORS.passwordInput, password, { delay: 60 });

  const clickedLogin = await safeClick(page, ['button.ladda-button-primary', 'button[type="submit"]']);
  if (!clickedLogin) {
    const viaText = await clickByText(page, ['log in', 'login', 'sign in', 'continue']);
    if (!viaText) {
      throw new Error('Login button not found.');
    }
  }

  await page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 90000 }).catch(() => null);
  await page.goto(TARGET_URL, { waitUntil: 'networkidle2' }).catch(() => null);
  await sleep(1200);

  classCards = await collectCardsBySelectors(page, SELECTORS.classCards, 'class');
  loginStatus = await getLoginStatus(page);
  if (classCards.length === 0 && loginStatus !== 1) {
    throw new Error(`Login did not complete (loginStatus=${loginStatus}).`);
  }
}

async function scrapeAlumniData(email, password, onProgress = () => {}, onData = () => {}) {
  const browser = await puppeteer.launch({
    headless: 'new',
    executablePath: process.env.CHROME_PATH || undefined,
    args: ['--no-sandbox', '--disable-setuid-sandbox']
  });

  const alumniData = [];
  const seen = new Set();

  try {
    const page = await browser.newPage();
    page.setDefaultTimeout(60000);
    await page.setViewport({ width: 1500, height: 960 });
    await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/137.0.0.0 Safari/537.36');

    onProgress({ message: 'Opening members page...' });
    await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' });

    onProgress({ message: 'Logging in...' });
    await loginIfNeeded(page, email, password);

    await waitForOne(page, SELECTORS.classCards, 30000).catch(() => null);
    let classCards = await collectCardsBySelectors(page, SELECTORS.classCards, 'class');
    if (classCards.length === 0) {
      const debug = await page.evaluate(() => ({
        url: location.href,
        title: document.title,
        loginStatus: (window.data && window.data.data && window.data.data.loginStatus)
          || (window._appData && window._appData.data && window._appData.data.loginStatus)
          || null,
        hasEmail: !!document.querySelector('#email, input[type="email"]'),
        hasPassword: !!document.querySelector('#passwordLogin, input[type="password"]'),
        bodyPreview: (document.body?.innerText || '').replace(/\s+/g, ' ').slice(0, 280)
      }));
      await page.screenshot({ path: path.join(__dirname, 'debug_class_list_not_found.png'), fullPage: true }).catch(() => null);
      const html = await page.content().catch(() => '');
      if (html) {
        fs.writeFileSync(path.join(__dirname, 'debug_class_list_not_found.html'), html);
      }
      throw new Error(`Class list not found. url=${debug.url} title=${debug.title} loginStatus=${debug.loginStatus} hasEmail=${debug.hasEmail} hasPassword=${debug.hasPassword} preview="${debug.bodyPreview}"`);
    }

    let classCount = classCards.length;
    onProgress({ message: `Found ${classCount} classes. Starting traversal...`, classesTotal: classCount });

    for (let classIndex = 0; classIndex < classCount; classIndex += 1) {
      classCards = await collectCardsBySelectors(page, SELECTORS.classCards, 'class');
      const classCard = classCards[classIndex];
      if (!classCard) {
        continue;
      }

      const className = classCard.text || `Class ${classIndex + 1}`;

      const yearMatch = className.match(/(19|20)\d{2}/);
      const passedOutYear = yearMatch ? yearMatch[0] : (className.replace(/\D/g, '').slice(0, 4) || 'Unknown');

      onProgress({
        message: `Opening ${className} (${classIndex + 1}/${classCount})...`,
        classesProcessed: classIndex + 1,
        classesTotal: classCount
      });

      try {
        const clickedClass = await clickCard(page, classCard);
        if (!clickedClass) {
          onProgress({ message: `Skipping ${className}: class card not clickable.` });
          continue;
        }
        await sleep(1200);

        const branchSelector = await waitForOne(page, SELECTORS.branchCards, 25000);
        if (!branchSelector) {
          onProgress({ message: `No branches visible in ${className}.` });
          await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => null);
          await sleep(1000);
          await waitForOne(page, SELECTORS.classCards, 20000).catch(() => null);
          continue;
        }

        const branchCards = await collectBranchCards(page, SELECTORS.branchCards).catch(() => []);
        const branchTotal = scrapeState.branchesTotal + branchCards.length;
        onProgress({
          message: `${className}: ${branchCards.length} branches found.`,
          branchesTotal: branchTotal
        });

        for (const branchMeta of branchCards) {
          const { idx, selector, branchName, degree } = branchMeta;

          try {
            await waitForOne(page, SELECTORS.branchCards, 20000);
            const branchNodes = await page.$$(selector || SELECTORS.branchCards[0]);
            const branchNode = branchNodes[idx];
            if (!branchNode) {
              continue;
            }

            onProgress({
              message: `Scraping ${className} -> ${branchName} (${degree})`,
              branchesProcessed: scrapeState.branchesProcessed + 1
            });

            await branchNode.click();
            await sleep(1400);

            const memberSelector = await waitForOne(page, SELECTORS.memberCards, 18000);
            if (!memberSelector) {
              await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => null);
              await sleep(1000);
              continue;
            }

            await autoExpandMembers(page);

            const members = await page.$$eval(memberSelector, (cards, selectorUsed) => {
              const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
              const ignoreExact = new Set(['settings', 'menu', 'filter', 'sort', 'logout', 'unknown']);
              const badPattern = /membermembers|^\d+\s*members?$/i;
              const actionPattern = /(connect|message|follow|invite|view profile)/i;
              const degreeLikePattern = /^(master|doctor|bachelor|ph\.?d|m\.?tech|m\.?sc|m\.?a|mba|integrated)/i;
              const output = [];
              const seen = new Set();

              for (const node of cards) {
                const root = selectorUsed === '.link-detail'
                  ? (node.closest('.maximize-width.border-box.padding-12, .border-box.padding-12, .member-card, [ng-repeat*="member"]') || node)
                  : node;

                const text = clean(root.innerText || root.textContent);
                if (!text) {
                  continue;
                }

                const lines = text.split('\n').map(clean).filter(Boolean);

                const nameFromEl = clean(
                  root.querySelector('a.link-detail, h3, h4, .font-16, .text-capitalize')?.textContent
                  || (node.matches && node.matches('a.link-detail') ? node.textContent : '')
                );

                let name = nameFromEl;
                if (!name) {
                  name = lines.find((line) => (
                    line.length > 2
                    && !badPattern.test(line)
                    && !actionPattern.test(line)
                    && !degreeLikePattern.test(line)
                  )) || '';
                }

                let location = clean(root.querySelector('div.overflow-ellipsis, .location, .designation, .font-14, .text-muted')?.textContent);
                if (!location) {
                  location = lines.find((line) => (
                    line !== name
                    && line.length > 2
                    && !badPattern.test(line)
                    && !actionPattern.test(line)
                    && !degreeLikePattern.test(line)
                  )) || '';
                }

                const normalizedName = clean(name);
                if (!normalizedName) {
                  continue;
                }

                if (ignoreExact.has(normalizedName.toLowerCase()) || badPattern.test(normalizedName)) {
                  continue;
                }

                const key = `${normalizedName.toLowerCase()}::${clean(location).toLowerCase()}`;
                if (!seen.has(key)) {
                  seen.add(key);
                  output.push({ name: normalizedName, location: clean(location) });
                }
              }

              return output;
            }, memberSelector);

            let addedInBranch = 0;
            for (const member of members) {
              const normalized = normalizeRecord(member, branchName, passedOutYear, degree);
              if (normalized.name === 'Unknown') {
                continue;
              }
              const key = `${normalized.name}::${normalized.location}::${normalized.passedOutYear}::${normalized.branch}::${normalized.degree}`;
              if (!seen.has(key)) {
                seen.add(key);
                alumniData.push(normalized);
                addedInBranch += 1;
              }
            }

            if (addedInBranch > 0) {
              onData(alumniData, false);
            }
            onProgress({ message: `Collected ${alumniData.length} unique records so far...`, total: alumniData.length });

            await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => null);
            await sleep(1100);
          } catch (branchError) {
            onProgress({ message: `Branch failed (${branchName}): ${branchError.message}` });
            await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => null);
            await sleep(1100);
          }
        }

        await page.goBack({ waitUntil: 'domcontentloaded' }).catch(() => null);
        await sleep(1200);
        await waitForOne(page, SELECTORS.classCards, 25000).catch(() => null);
        classCards = await collectCardsBySelectors(page, SELECTORS.classCards, 'class');
        classCount = classCards.length || classCount;
      } catch (classError) {
        onProgress({ message: `Class failed (${className}): ${classError.message}` });
        await page.goto(TARGET_URL, { waitUntil: 'domcontentloaded' }).catch(() => null);
        await waitForOne(page, SELECTORS.classCards, 30000).catch(() => null);
      }
    }

    onData(alumniData, true);
    onProgress({ message: `Finished. ${alumniData.length} records collected.`, total: alumniData.length });
    return alumniData;
  } finally {
    await browser.close();
  }
}

async function runStartupScrapeIfEnvAvailable() {
  const email = process.env.ALUMNI_EMAIL || process.env.EMAIL;
  const password = process.env.ALUMNI_PASSWORD || process.env.PASSWORD;

  if (!email || !password) {
    console.log('[startup] .env credentials not found. Skipping auto scrape.');
    return;
  }

  if (scrapeState.running) {
    return;
  }

  try {
    resetStateForRun('Startup scrape running...');
    writeDataSnapshot([]);
    let lastPersistAt = 0;
    const persistLiveData = (snapshot, force = false) => {
      const now = Date.now();
      if (!force && now - lastPersistAt < 1000) {
        return;
      }
      lastPersistAt = now;
      writeDataSnapshot(snapshot);
    };

    const data = await scrapeAlumniData(
      email,
      password,
      (progress) => updateProgress(progress),
      (snapshot, force) => persistLiveData(snapshot, force)
    );
    persistLiveData(data, true);

    scrapeState = {
      ...scrapeState,
      running: false,
      lastRunAt: new Date().toISOString(),
      total: data.length,
      message: `Startup scrape complete with ${data.length} records`
    };
    appendLog(scrapeState.message);
  } catch (error) {
    scrapeState = {
      ...scrapeState,
      running: false,
      message: `Startup scrape failed: ${error.message}`
    };
    appendLog(scrapeState.message);
    console.error('[startup] scrape failed:', error.message);
  }
}

function startServer(port, retried = false) {
  const server = app.listen(port, async () => {
    console.log(`Open http://localhost:${port} in your browser`);
    await runStartupScrapeIfEnvAvailable();
  });

  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE' && !retried) {
      const fallbackPort = Number(port) + 1;
      console.error(`Port ${port} is already in use. Retrying on ${fallbackPort}...`);
      startServer(fallbackPort, true);
      return;
    }

    console.error(`Server failed to start: ${error.message}`);
    process.exit(1);
  });
}

startServer(PORT);
