import { expect, test } from '@playwright/test';
import { installVirtualEsn00 } from './helpers/mockEsn00Ble';

test.describe('Weight + Food, Numeric Sanitization, and Meal Logging', () => {
  test('renders single Bluetooth pill and zero outer page scroll', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Weight + Food' })).toBeVisible();

    const btPills = page.getByRole('button', { name: 'Bluetooth' });
    await expect(btPills).toHaveCount(1);

    const overflow = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    }));
    expect(overflow.scrollHeight).toBeLessThanOrEqual(overflow.innerHeight + 1);
  });

  test('allows empty string, strips leading zeros (073 -> 73), and logs tapped food to Today Meals', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Weight + Food' }).click();

    await expect(page.getByText('Manual Add')).toBeVisible();
    const weightInput = page.getByLabel('Portion amount');
    await expect(weightInput).toHaveValue('');

    // Typing "073" strips unintended leading zero -> "73", and clearing stays ""
    await weightInput.type('073');
    await expect(weightInput).toHaveValue('73');
    await weightInput.fill('');
    await expect(weightInput).toHaveValue('');
    await weightInput.type('073');
    await expect(weightInput).toHaveValue('73');

    // Chicken Breast (165 kcal/100g) * 0.73 = 120 kcal
    const chickenRow = page.getByRole('button', { name: /Chicken Breast, grilled\/cooked/i }).first();
    await expect(chickenRow).toBeVisible();
    await chickenRow.click();

    // Sheet closes cleanly, floating toast appears, and logged entry shows in Today's Meals
    await expect(page.getByText('Manual Add')).toBeHidden();
    await expect(page.getByRole('status')).toContainText('Added Chicken Breast, grilled/cooked');
    await expect(page.getByRole('status')).toContainText('73g · +120 kcal');
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();
    await expect(page.getByText('Chicken Breast, grilled/cooked', { exact: true })).toBeVisible();
    await expect(page.getByText(/120 kcal · P23/).first()).toBeVisible();
  });

  test('offline mode selects and logs food immediately with toast confirmation', async ({
    page,
    context,
  }) => {
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Weight + Food' })).toBeVisible();

    await context.setOffline(true);
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await expect(page.getByText('Manual Add')).toBeVisible();

    await page.locator('input[placeholder*="Search all DBs"]').fill('chicken');
    await expect(page.getByText(/Offline — showing local/)).toBeVisible();

    await page.getByRole('button', { name: /Chicken Breast, grilled\/cooked/i }).first().click();
    await expect(page.getByText('Manual Add')).toBeHidden();
    await expect(page.getByRole('status')).toContainText('Added Chicken Breast, grilled/cooked');
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();
    await expect(page.getByText('Chicken Breast, grilled/cooked', { exact: true })).toBeVisible();
    await context.setOffline(false);
  });

  test('syncs logged meals across open sibling tab / PWA window without reload', async ({
    page,
    context,
  }) => {
    await page.goto('/');
    await expect(page.getByText("Today's Meals (0)")).toBeVisible();

    const pwaWindow = await context.newPage();
    await pwaWindow.goto('/');
    await expect(pwaWindow.getByText("Today's Meals (0)")).toBeVisible();

    // Log a food in page; pwaWindow should update live via BroadcastChannel + storage sync
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await page.getByRole('button', { name: /Chicken Breast, grilled\/cooked/i }).first().click();

    await expect(pwaWindow.getByText("Today's Meals (1)")).toBeVisible();
    await expect(
      pwaWindow.getByText('Chicken Breast, grilled/cooked', { exact: true }),
    ).toBeVisible();
  });

  test('handles liquid ml, fl oz, and Recently Used 414ml protein shake with 26g protein (never 99g)', async ({
    page,
  }) => {
    await page.goto('/');

    // Add a 414ml (26g protein) shake via Data -> Foods -> + Food entering package per-serving values directly
    await page.getByRole('button', { name: 'Data' }).click();
    await page.getByRole('button', { name: /Foods \(/ }).click();
    await page.getByRole('button', { name: 'Food', exact: true }).click();

    await page.locator('input[placeholder="Food name"]').fill('Core Power 26 Shake');
    await page.getByRole('button', { name: 'Unit milliliters' }).click();
    await page.locator('input[placeholder="Serving size (ml)"]').fill('414');
    await page.locator('input[placeholder="0"]').nth(0).fill('170');
    await page.locator('input[placeholder="0"]').nth(1).fill('26');
    await page.locator('input[placeholder="0"]').nth(2).fill('6');
    await page.locator('input[placeholder="0"]').nth(3).fill('4.5');
    await expect(page.getByText(/Normalized: 41\.1 kcal\/100ml/)).toBeVisible();
    await page.getByRole('button', { name: 'Save Food' }).click();

    // Data -> Foods list summarizes by the item's serving size (414ml), not per 100ml
    await page.locator('input[placeholder*="Search Local"]').fill('Core Power 26 Shake');
    await expect(page.getByText(/170 kcal\/414ml · P26 C6 F4\.5/)).toBeVisible();

    // Switch to Scale tab -> Weight + Food in Auto mode: tapping the shake logs 414ml automatically
    await page.getByRole('button', { name: 'Scale' }).click();
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    const amountInput = page.getByLabel('Portion amount');
    await expect(amountInput).toHaveValue('');

    await page.locator('input[placeholder*="Search all DBs"]').fill('Core Power 26 Shake');
    await page.getByRole('button', { name: /Core Power 26 Shake/i }).first().click();

    await expect(page.getByRole('status')).toContainText('Added Core Power 26 Shake');
    await expect(page.getByRole('status')).toContainText('414ml · +170 kcal (P26g');
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();
    await expect(page.getByText(/170 kcal · P26g C6g F5g · 414ml/)).toBeVisible();

    // Re-open Weight + Food, override with explicit 100g -> Recently Used offers "Use 414ml" quick button (26g protein)
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await amountInput.fill('100');

    const use414Btn = page.getByRole('button', { name: 'Use 414ml' });
    await expect(use414Btn).toBeVisible();
    await use414Btn.click();
    await expect(page.getByText("Today's Meals (2)")).toBeVisible();
    await expect(page.getByRole('status')).toContainText('414ml · +170 kcal (P26g');

    // Verify 14 fl oz unit conversion (~414ml) also scales to 26g protein
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    const unitSelect = page.locator('select[aria-label="Unit"]');
    await unitSelect.selectOption('fl_oz');
    await page.getByRole('button', { name: '14 fl oz', exact: true }).click();
    await page.locator('input[placeholder*="Search all DBs"]').fill('Core Power 26 Shake');
    await page.getByRole('button', { name: /Core Power 26 Shake/i }).first().click();
    await expect(page.getByText("Today's Meals (3)")).toBeVisible();
    await expect(page.getByRole('status')).toContainText('14 fl oz · +170 kcal (P26g');
  });

  test('MealEditorModal ingredient grams allow empty string and rescale without zeroing macros', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Weight + Food' }).click();

    const weightInput = page.getByLabel('Portion amount');
    await weightInput.type('100');
    await page.getByRole('button', { name: /Chicken Breast, grilled\/cooked/i }).first().click();

    await expect(page.getByText("Today's Meals (1)")).toBeVisible();
    // Resting meal row has no inline Edit/Delete buttons; tap expands ingredients & actions
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    const mealRow = page.locator('[data-testid^="meal-row-"]').first();
    await mealRow.click();
    await expect(page.getByRole('button', { name: 'Save Meal', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();
    // Collapse back, then horizontally swipe row to open Edit Logged Meal modal
    await mealRow.click();
    await expect(page.getByRole('button', { name: 'Save Meal', exact: true })).toHaveCount(0);

    const box = await mealRow.boundingBox();
    if (!box) throw new Error('Expected meal row bounding box');
    await page.mouse.move(box.x + box.width - 24, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect(page.getByText('Edit Logged Meal')).toBeVisible();

    const ingredientGrams = page.locator('input[placeholder="0"]').last();
    await expect(ingredientGrams).toHaveValue('100');

    await ingredientGrams.fill('');
    await expect(ingredientGrams).toHaveValue('');

    await ingredientGrams.type('0150');
    await expect(ingredientGrams).toHaveValue('150');

    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Edit Logged Meal')).toBeHidden();
    // 150g of Chicken Breast = 248 kcal
    await expect(page.getByText(/248 kcal · P47.*150g/)).toBeVisible();
  });

  test('Manual Macros allows empty inputs, logs meal, and persists across reload', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Manual Macros' }).click();

    await page.locator('input[placeholder*="Protein Shake"]').fill('Post-Workout Bowl');
    const kcalInput = page.locator('input[placeholder="kcal"]');
    await kcalInput.fill('');
    await expect(kcalInput).toHaveValue('');
    await kcalInput.type('0450');
    await expect(kcalInput).toHaveValue('450');

    await page.getByRole('button', { name: 'Save Entry' }).click();
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();
    await expect(page.getByText('Post-Workout Bowl', { exact: true })).toBeVisible();

    await page.reload();
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();
    await expect(page.getByText('Post-Workout Bowl', { exact: true })).toBeVisible();
  });

  test('Weight + AI uses the imported actual serving size (150g and 414ml) instead of defaulting to 100g', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Weight + AI' }).click();
    await expect(page.getByText('Manual Add')).toBeVisible();

    const aiNameBox = page.getByLabel('Food or product name for AI');
    await expect(aiNameBox).toBeVisible();
    const aiNameRect = await aiNameBox.boundingBox();
    expect(aiNameRect?.height ?? 0).toBeGreaterThanOrEqual(72);
    expect(aiNameRect?.width ?? 0).toBeGreaterThanOrEqual(260);

    const jsonBox = page.locator('textarea[placeholder="Paste AI JSON response here..."]');
    await jsonBox.fill(
      JSON.stringify({
        name: 'Oikos Triple Zero Yogurt',
        servingLabel: '1 container (150g)',
        servingGrams: 150,
        kcal: 90,
        proteinG: 15,
        carbsG: 7,
        fatG: 0,
      }),
    );

    const selectBtn150 = page.getByRole('button', { name: 'Save & Select 150g (90 kcal)' });
    await expect(selectBtn150).toBeVisible();
    await selectBtn150.click();

    await expect(page.getByRole('status')).toContainText('Added Oikos Triple Zero Yogurt');
    await expect(page.getByRole('status')).toContainText('150g · +90 kcal (P15g');
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();
    await expect(page.getByText(/90 kcal · P15g C7g F0g · 150g/)).toBeVisible();

    // Liquid AI import (414 ml) switches to ml and logs 414ml instead of 100g
    await page.getByRole('button', { name: 'Weight + AI' }).click();
    await jsonBox.fill(
      JSON.stringify({
        name: 'Fairlife Core Power Vanilla',
        servingLabel: '1 bottle (414 ml)',
        servingUnit: 'ml',
        servingGrams: 414,
        kcal: 170,
        proteinG: 26,
        carbsG: 6,
        fatG: 4.5,
      }),
    );

    const selectBtn414 = page.getByRole('button', { name: 'Save & Select 414ml (170 kcal)' });
    await expect(selectBtn414).toBeVisible();
    await selectBtn414.click();

    await expect(page.getByRole('status')).toContainText('Added Fairlife Core Power Vanilla');
    await expect(page.getByRole('status')).toContainText('414ml · +170 kcal (P26');
    await expect(page.getByText("Today's Meals (2)")).toBeVisible();
  });

  test('Meal Time Windows in Settings automatically select meal type when logging', async ({
    page,
  }) => {
    await page.goto('/');
    const currentHour = new Date().getHours();

    // Configure Breakfast/Lunch/Dinner windows so current hour strictly falls inside Dinner
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByRole('heading', { name: 'Meal Time Windows (24h)' })).toBeVisible();

    const bf = (currentHour + 2) % 24;
    const lu = (currentHour + 4) % 24;
    const diEnd = (currentHour + 1) % 24;
    await page.getByLabel('Breakfast start hour').fill(String(bf));
    await page.getByLabel('Breakfast end hour').fill(String(bf));
    await page.getByLabel('Lunch start hour').fill(String(lu));
    await page.getByLabel('Lunch end hour').fill(String(lu));
    await page.getByLabel('Dinner start hour').fill(String(currentHour));
    await page.getByLabel('Dinner end hour').fill(String(diEnd));
    await page.getByRole('button', { name: 'Save Windows' }).click();

    await page.getByRole('button', { name: 'Scale', exact: true }).click();
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await expect(page.locator('select').first()).toHaveValue('dinner');

    // Tapping Barcode inside Manual Add automatically opens camera barcode scanner modal
    await page.getByRole('button', { name: 'Barcode', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Scan Product Barcode' })).toBeVisible();
  });

  test('Auto-serving logs seed portion (Banana 118g), defaults bulk items to 100g, and normalizes per-serving Custom food', async ({
    page,
  }) => {
    await page.goto('/');

    // 1) Seed food with standard serving (Banana 118g -> 105 kcal) logs 118g automatically in Auto mode
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await expect(page.getByLabel('Portion amount')).toHaveValue('');
    await page.locator('input[placeholder*="Search all DBs"]').fill('Banana');
    await page.getByRole('button', { name: /Banana/i }).first().click();

    await expect(page.getByRole('status')).toContainText('Added Banana');
    await expect(page.getByRole('status')).toContainText('118g · +105 kcal');

    // 2) Bulk meat without a fixed serving size (Chicken Breast) defaults reasonably to 100g (165 kcal)
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await page.locator('input[placeholder*="Search all DBs"]').fill('Chicken Breast');
    await page.getByRole('button', { name: /Chicken Breast, grilled\/cooked/i }).first().click();
    await expect(page.getByRole('status')).toContainText('100g · +165 kcal');

    // 3) Create a custom food entered per 55g bar via Custom tab in Add Ingredient
    const chickenRow = page.locator('[data-testid^="meal-row-"]').first();
    const box = await chickenRow.boundingBox();
    if (!box) throw new Error('Expected meal row bounding box');
    await page.mouse.move(box.x + box.width - 24, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 20, box.y + box.height / 2, { steps: 10 });
    await page.mouse.up();
    await expect(page.getByText('Edit Logged Meal')).toBeVisible();

    await page.getByRole('button', { name: 'Add Ingredient' }).click();
    await page.getByRole('button', { name: 'Custom', exact: true }).click();
    await page.locator('input[placeholder="Custom food name"]').fill('Quest Protein Bar');
    await page.locator('input[placeholder="Serving size (g)"]').fill('55');
    await page.locator('input[placeholder*="Serving label"]').fill('1 bar (55g)');
    await page.locator('input[placeholder="kcal/55g"]').fill('210');
    await page.locator('input[placeholder="P/55g"]').fill('20');
    await page.locator('input[placeholder="C/55g"]').fill('22');
    await page.locator('input[placeholder="F/55g"]').fill('7');
    await expect(page.getByText(/Normalized: 381\.8 kcal\/100g/)).toBeVisible();
    await page.getByRole('button', { name: 'Save Custom Food & Select' }).click();

    await expect(page.getByText('Quest Protein Bar')).toBeVisible();
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Edit Logged Meal')).toBeHidden();

    // 4) Re-open Weight + Food in Auto mode and tap the saved custom bar -> logs 55g / 210 kcal directly
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await page.locator('input[placeholder*="Search all DBs"]').fill('Quest Protein Bar');
    await page.getByRole('button', { name: /Quest Protein Bar/i }).first().click();

    await expect(page.getByRole('status')).toContainText('Added Quest Protein Bar');
    await expect(page.getByRole('status')).toContainText('55g · +210 kcal (P20g');
  });

  test('saves missing barcode items via Ask AI, Create Custom, and Search & Link for future local scans', async ({
    page,
  }) => {
    await page.route('**/world.openfoodfacts.org/**', (route) =>
      route.fulfill({ status: 404, body: '' }),
    );
    await page.route('**/api.nal.usda.gov/**', (route) =>
      route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ foods: [] }),
      }),
    );

    const openBarcodeTabAndLookup = async (code: string) => {
      await page.getByRole('button', { name: 'Barcode Scan' }).click();
      await expect(page.getByRole('heading', { name: 'Scan Product Barcode' })).toBeVisible();
      await page.locator('.lucide-x').last().locator('..').click();
      await expect(page.getByRole('heading', { name: 'Scan Product Barcode' })).toBeHidden();
      await page.locator('input[placeholder="Enter UPC / EAN barcode..."]').fill(code);
      await page.getByRole('button', { name: 'Lookup', exact: true }).click();
    };

    await page.goto('/');

    // 1) Ask AI auto-saves immediately on parse (even without clicking Save & Select) + UPC-A/EAN-13 match
    await openBarcodeTabAndLookup('099988877766');
    await expect(page.getByText(/No product found.*099988877766/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ask AI →' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Search & Link →' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create Custom →' })).toBeVisible();

    await page.getByRole('button', { name: 'Ask AI →' }).click();
    await page.locator('textarea[placeholder="Paste AI JSON response here..."]').fill(
      JSON.stringify({
        name: 'Alani Nu Witchs Brew',
        servingLabel: '1 can (355 ml)',
        servingUnit: 'ml',
        servingGrams: 355,
        kcal: 15,
        proteinG: 0,
        carbsG: 4,
        fatG: 0,
      }),
    );
    await expect(page.getByText('Saved to Food DB · #099988877766')).toBeVisible();

    await page.getByRole('button', { name: 'Close Manual Add' }).click();
    await expect(page.getByText('Manual Add')).toBeHidden();

    await openBarcodeTabAndLookup('0099988877766');
    await expect(page.getByText('#099988877766')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select 355ml (15 kcal)' })).toBeVisible();

    // 2) Create Custom saves barcode permanently
    await page.locator('input[placeholder="Enter UPC / EAN barcode..."]').fill('088877766655');
    await page.getByRole('button', { name: 'Lookup', exact: true }).click();
    await expect(page.getByText(/No product found.*088877766655/)).toBeVisible();

    await page.getByRole('button', { name: 'Create Custom →' }).click();
    await expect(page.locator('input[placeholder="Barcode (optional)"]')).toHaveValue('088877766655');
    await page.locator('input[placeholder="Custom food name"]').fill('Built Puff Bar');
    await page.locator('input[placeholder="Serving size (g)"]').fill('40');
    await page.locator('input[placeholder="kcal/40g"]').fill('140');
    await page.locator('input[placeholder="P/40g"]').fill('17');
    await page.locator('input[placeholder="C/40g"]').fill('14');
    await page.locator('input[placeholder="F/40g"]').fill('2.5');
    await page.getByRole('button', { name: 'Save Custom Food & Select' }).click();
    await expect(page.getByRole('status')).toContainText('Added Built Puff Bar');
    await expect(page.getByRole('status')).toContainText('40g · +140 kcal (P17g');

    await openBarcodeTabAndLookup('088877766655');
    await expect(page.getByText('#088877766655')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select 40g (140 kcal)' })).toBeVisible();

    // 3) Search & Link saves barcode onto existing food (Banana)
    await page.locator('input[placeholder="Enter UPC / EAN barcode..."]').fill('077766655544');
    await page.getByRole('button', { name: 'Lookup', exact: true }).click();
    await expect(page.getByText(/No product found.*077766655544/)).toBeVisible();

    await page.getByRole('button', { name: 'Search & Link →' }).click();
    await expect(page.getByText(/Linking barcode #077766655544/)).toBeVisible();
    await page.locator('input[placeholder*="Search all DBs"]').fill('Banana');
    await page.getByRole('button', { name: /Banana/i }).first().click();
    await expect(page.getByRole('status')).toContainText('Added Banana');
    await expect(page.getByRole('status')).toContainText('118g · +105 kcal');

    await openBarcodeTabAndLookup('077766655544');
    await expect(page.getByText('#077766655544')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select 118g (105 kcal)' })).toBeVisible();
  });

  test('weighs out and logs manual + scale meals for Tomorrow without affecting Today', async ({
    page,
  }) => {
    const scale = await installVirtualEsn00(page);
    await page.goto('/');

    // 1) Switch to Tomorrow via main header day switcher (zero outer page scroll)
    await page.getByRole('button', { name: 'Next day' }).click();
    await expect(page.getByText('Tomorrow Calories')).toBeVisible();
    await expect(page.getByText("Tomorrow's Meals (0)")).toBeVisible();

    const overflow = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    }));
    expect(overflow.scrollHeight).toBeLessThanOrEqual(overflow.innerHeight + 1);

    // 2) Manual Add Banana for Tomorrow -> stays on Tomorrow even after window focus event
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await page.locator('input[placeholder*="Search all DBs"]').fill('Banana');
    await page.getByRole('button', { name: /Banana/i }).first().click();

    await expect(page.getByRole('status')).toContainText('for Tomorrow');
    await expect(page.getByText("Tomorrow's Meals (1)")).toBeVisible();

    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.getByText("Tomorrow's Meals (1)")).toBeVisible();

    // 3) Switch back to Today -> clean and separate from Tomorrow
    await page.getByRole('button', { name: 'Previous day' }).click();
    await expect(page.getByText("Today's Meals (0)")).toBeVisible();

    // 4) Override Manual Add target date to Tomorrow while viewing Today -> switches to Tomorrow's Meals (2)
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await page.getByRole('button', { name: 'Tomorrow', exact: true }).click();
    await page.locator('input[placeholder*="Search all DBs"]').fill('Chicken Breast');
    await page.getByRole('button', { name: /Chicken Breast, grilled\/cooked/i }).first().click();

    await expect(page.getByRole('status')).toContainText('for Tomorrow');
    await expect(page.getByText("Tomorrow's Meals (2)")).toBeVisible();

    // 5) Connect virtual ESN00 scale while on Tomorrow, weigh +150g rice, log directly to Tomorrow's Meals (3)
    await page.getByRole('button', { name: 'Bluetooth' }).click();
    await expect(page.getByText("Tomorrow's Meals (2)")).toBeVisible();
    await scale.emitPlateau(150, 12, 110);
    await page.getByRole('button', { name: '+ Lock +150g' }).click();
    await page.getByRole('button', { name: /Rungs \(1\)/ }).click();
    await page.locator('[data-testid^="rung-row-"]').first().click();
    await page.getByRole('button', { name: 'Assign Food' }).first().click();
    await page.locator('input[placeholder*="Search all DBs"]').fill('Jasmine');
    await page.getByRole('button', { name: /White Jasmine Rice, cooked/i }).first().click();

    const expectedTomorrowKey = await page.evaluate(() => {
      const d = new Date();
      d.setDate(d.getDate() + 1);
      const y = d.getFullYear();
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${y}-${m}-${day}`;
    });
    await expect(page.getByLabel('Scale meal date')).toHaveValue(expectedTomorrowKey);

    await page.getByRole('button', { name: 'Log (1)' }).last().click();
    await expect(page.getByRole('status')).toContainText('for Tomorrow');
    await page.getByRole('button', { name: 'Close Scale Rungs (1)' }).click();
    await expect(page.getByText("Tomorrow's Meals (3)")).toBeVisible();

    // Switch back to Today -> Today's Meals (0) remains completely untouched
    await page.getByRole('button', { name: 'Previous day' }).click();
    await expect(page.getByText("Today's Meals (0)")).toBeVisible();
  });

  test('creates a multi-item portion-breakdown meal via AI prompt without requiring scale weight', async ({
    page,
  }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'AI', exact: true }).click();

    await expect(page.getByText('Create Meal with AI')).toBeVisible();
    await expect(page.getByText('Portion breakdown', { exact: true })).toBeVisible();

    await page
      .locator('textarea[placeholder*="Describe your meal or batch"]')
      .fill('2 scrambled eggs, 2 slices sourdough toast, 1 cup orange juice');
    await page.getByLabel('Meal servings').fill('2');
    await page.getByRole('button', { name: 'Preview', exact: true }).click();

    const preview = page.locator('pre');
    await expect(preview).toContainText('Cross-reference nutritional facts using live web search');
    await expect(preview).toContainText('USDA FoodData Central');
    await expect(preview).toContainText('Open Food Facts');
    await expect(preview).toContainText('EVERY distinct food item listed separately');
    await expect(preview).toContainText('portionLabel');
    await expect(preview).toContainText('Total servings in this meal/batch: 2');
    await expect(preview).not.toContainText('500 g');
    await expect(preview).not.toContainText('Measured gross weight on scale');

    await page.getByRole('button', { name: /2\. Paste & Log/ }).click();
    const portionMealJson = JSON.stringify({
      schemaVersion: 2,
      title: 'Eggs, Toast & OJ',
      components: [
        {
          name: 'Scrambled Eggs',
          portionLabel: '2 large eggs',
          servingUnit: 'g',
          estimatedGrams: 100,
          kcal: 148,
          proteinG: 10,
          carbsG: 1.6,
          fatG: 11,
        },
        {
          name: 'Sourdough Toast',
          portionLabel: '2 slices',
          servingUnit: 'g',
          estimatedGrams: 90,
          kcal: 245,
          proteinG: 9,
          carbsG: 48,
          fatG: 1.5,
        },
        {
          name: 'Orange Juice',
          portionLabel: '1 cup',
          servingUnit: 'ml',
          estimatedGrams: 240,
          kcal: 110,
          proteinG: 1.7,
          carbsG: 26,
          fatG: 0.5,
        },
      ],
    });
    await page
      .locator('textarea[placeholder*="Paste AI JSON response here"]')
      .fill(portionMealJson);

    await expect(page.getByRole('heading', { name: 'Eggs, Toast & OJ' })).toBeVisible();
    await expect(page.getByText('Portion breakdown • 3 items • 2 srv')).toBeVisible();
    await expect(page.getByText('2 large eggs', { exact: true })).toBeVisible();
    await expect(page.getByText('2 slices', { exact: true })).toBeVisible();
    await expect(page.getByText('240ml • 110 kcal', { exact: true })).toBeVisible();
    await expect(page.getByText(/Tare \(/)).toHaveCount(0);

    await page.getByRole('button', { name: 'Save (2 srv)' }).click();
    await expect(page.getByRole('status')).toContainText('2 servings');

    await page.getByRole('button', { name: 'Log 503 kcal' }).click();
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();
    await page.locator('[data-testid^="meal-row-"]').first().click();
    await expect(page.getByText(/Scrambled Eggs — 2 large eggs/)).toBeVisible();
    await expect(page.getByText(/Orange Juice — 1 cup/)).toBeVisible();
  });

  test('supports horizontal swipe gesture navigation between pages without hijacking meal row swipes', async ({
    page,
  }) => {
    await page.goto('/');

    const swipeMain = async (direction: 'left' | 'right') => {
      const box = await page.getByTestId('main-swipe-area').boundingBox();
      expect(box).not.toBeNull();
      const y = box!.y + 90;
      const startX = direction === 'left' ? box!.x + box!.width * 0.78 : box!.x + box!.width * 0.22;
      const endX = direction === 'left' ? box!.x + box!.width * 0.2 : box!.x + box!.width * 0.8;
      await page.mouse.move(startX, y);
      await page.mouse.down();
      await page.mouse.move((startX + endX) / 2, y, { steps: 4 });
      await page.mouse.move(endX, y, { steps: 4 });
      await page.mouse.up();
    };

    // Scale -> Data -> AI -> Settings
    await swipeMain('left');
    await expect(page.getByRole('button', { name: 'Trends', exact: true })).toBeVisible();

    await swipeMain('left');
    await expect(page.getByText('Create Meal with AI')).toBeVisible();

    await swipeMain('left');
    await expect(page.getByRole('heading', { name: 'Scale Auto-Lock Delay' })).toBeVisible();

    // Swiping left again at the end stays on Settings
    await swipeMain('left');
    await expect(page.getByRole('heading', { name: 'Scale Auto-Lock Delay' })).toBeVisible();

    // Swipe back right: Settings -> AI -> Data -> Scale
    await swipeMain('right');
    await expect(page.getByText('Create Meal with AI')).toBeVisible();
    await swipeMain('right');
    await expect(page.getByRole('button', { name: 'Trends', exact: true })).toBeVisible();
    await swipeMain('right');
    await expect(page.getByText("Today's Meals (0)")).toBeVisible();

    // Log a meal, then swipe horizontally on the meal row -> opens MealEditorModal without switching to Data tab
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await page.getByRole('button', { name: /Banana/i }).first().click();
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();

    const mealBox = await page.locator('[data-testid^="meal-row-"]').first().boundingBox();
    expect(mealBox).not.toBeNull();
    const my = mealBox!.y + mealBox!.height / 2;
    await page.mouse.move(mealBox!.x + mealBox!.width * 0.75, my);
    await page.mouse.down();
    await page.mouse.move(mealBox!.x + mealBox!.width * 0.25, my, { steps: 6 });
    await page.mouse.up();

    // Should open editor modal and still be on Scale tab (NOT Data tab)
    await expect(page.getByRole('heading', { name: 'Edit Logged Meal' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Trends', exact: true })).toHaveCount(0);
  });

  test('fits 375x667 mobile viewport with 14px base font and keeps Log buttons visible above nav', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 667 });
    const scale = await installVirtualEsn00(page);
    await page.goto('/');

    const fontCheck = await page.evaluate(() => ({
      fontSize: getComputedStyle(document.documentElement).fontSize,
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    }));
    expect(fontCheck.fontSize).toBe('14px');
    expect(fontCheck.scrollHeight).toBeLessThanOrEqual(fontCheck.innerHeight + 1);

    // Connect virtual ESN00 scale and lock 5 food rungs
    await page.getByRole('button', { name: 'Bluetooth' }).click();
    let totalG = 0;
    for (let i = 1; i <= 5; i++) {
      await page.getByRole('button', { name: /Next Lock Food/i }).click();
      await page.getByRole('button', { name: /Chicken Breast, grilled\/cooked/i }).first().click();
      totalG += 50;
      await scale.emitPlateau(totalG, 12, 110);
      await page.getByRole('button', { name: '+ Lock +50g' }).click();
    }

    await expect(page.getByRole('button', { name: /Rungs \(5\)/ })).toBeVisible();
    const navBox = await page.locator('nav').boundingBox();
    expect(navBox).not.toBeNull();

    const rungsBtnBox = await page.getByRole('button', { name: /Rungs \(5\)/ }).boundingBox();
    const logBtnBox = await page.getByRole('button', { name: 'Log (5)' }).boundingBox();
    expect(rungsBtnBox).not.toBeNull();
    expect(logBtnBox).not.toBeNull();
    expect(rungsBtnBox!.y + rungsBtnBox!.height).toBeLessThanOrEqual(navBox!.y + 1);
    expect(logBtnBox!.y + logBtnBox!.height).toBeLessThanOrEqual(navBox!.y + 1);

    const overflowAfterRungs = await page.evaluate(() => ({
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    }));
    expect(overflowAfterRungs.scrollHeight).toBeLessThanOrEqual(overflowAfterRungs.innerHeight + 1);

    // Open Rungs (5) sheet and verify Log (5) button stays fully inside 667px viewport
    await page.getByRole('button', { name: /Rungs \(5\)/ }).click();
    const sheetLogBox = await page.getByRole('button', { name: 'Log (5)' }).last().boundingBox();
    expect(sheetLogBox).not.toBeNull();
    expect(sheetLogBox!.y + sheetLogBox!.height).toBeLessThanOrEqual(667);
    await page.getByRole('button', { name: 'Close Scale Rungs (5)' }).click();

    // Switch to AI tab, paste a 6-component meal JSON, and verify Log button stays above nav
    await page.getByRole('navigation').getByRole('button', { name: 'AI', exact: true }).click();
    await page.getByRole('button', { name: /2\. Paste & Log/ }).click();
    const sixItemMealJson = JSON.stringify({
      schemaVersion: 2,
      title: 'Six-Item Macro Bowl',
      components: Array.from({ length: 6 }, (_, idx) => ({
        name: `Bowl Item ${idx + 1}`,
        portionLabel: '1 portion',
        servingUnit: 'g',
        estimatedGrams: 60,
        kcal: 100,
        proteinG: 8,
        carbsG: 10,
        fatG: 3,
      })),
    });
    await page
      .locator('textarea[placeholder*="Paste AI JSON response here"]')
      .fill(sixItemMealJson);

    const aiLogBox = await page.getByRole('button', { name: 'Log 600 kcal' }).boundingBox();
    expect(aiLogBox).not.toBeNull();
    expect(aiLogBox!.y + aiLogBox!.height).toBeLessThanOrEqual(navBox!.y + 1);
  });

  test('exports and restores full backup including meals, saved meals, foods, containers, goals & settings', async ({
    page,
  }) => {
    await page.goto('/');

    // 1) Create a custom food with barcode via Data -> Foods -> Food
    await page.getByRole('navigation').getByRole('button', { name: 'Data', exact: true }).click();
    await page.getByRole('button', { name: /Foods \(/ }).click();
    await page.getByRole('button', { name: 'Food', exact: true }).click();
    await page.locator('input[placeholder="Food name"]').fill('My Whey Isolate');
    await page.locator('input[placeholder="Barcode"]').fill('088877766655');
    await page.locator('input[placeholder="0"]').first().fill('380');
    await page.getByRole('button', { name: 'Save Food' }).click();
    await expect(page.getByText('My Whey Isolate', { exact: true })).toBeVisible();

    // Log the custom food via Scale -> Weight + Food
    await page.getByRole('navigation').getByRole('button', { name: 'Scale', exact: true }).click();
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await page.locator('input[placeholder*="Search all DBs"]').fill('My Whey Isolate');
    await page.getByRole('button', { name: /My Whey Isolate/i }).first().click();
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();

    // 2) Create a Saved Meal ("Prep Chili") via Data -> Meals -> Meal
    await page.getByRole('navigation').getByRole('button', { name: 'Data', exact: true }).click();
    await page.getByRole('button', { name: /Meals \(0\)/ }).click();
    await page.getByRole('button', { name: 'Meal', exact: true }).click();
    await page.locator('input[placeholder*="Meal name"]').fill('Prep Chili');
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(page.getByText('Prep Chili', { exact: true })).toBeVisible();

    // 3) Update all 4 Daily Targets, Light theme, Auto-Lock 5s, custom container, and USDA API key
    await page.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Light', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-glass-theme', 'quartz');
    await page.locator('input[placeholder="2200"]').fill('2500');
    await page.locator('input[placeholder="165"]').fill('190');
    await page.locator('input[placeholder="220"]').fill('260');
    await page.locator('input[placeholder="70"]').fill('75');
    await page.getByRole('button', { name: 'Save Targets' }).click();
    await page.getByRole('button', { name: '5s', exact: true }).click();

    await page.getByRole('button', { name: 'Bowls', exact: true }).click();
    await page.locator('input[placeholder*="Container name"]').fill('Glass Meal Box');
    await page.locator('input[placeholder="grams"]').fill('310');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByText('Glass Meal Box')).toBeVisible();

    await page.getByRole('button', { name: 'Data', exact: true }).first().click();
    await page.locator('input[placeholder="DEMO_KEY"]').fill('TEST_USDA_KEY_123');
    await page.getByRole('button', { name: 'Save Key', exact: true }).click();

    // 4) Export Full JSON from Data -> Backup and verify complete backup contents
    await page.getByRole('navigation').getByRole('button', { name: 'Data', exact: true }).click();
    await page.getByRole('button', { name: 'Backup', exact: true }).click();
    await expect(page.getByText(/1 meals · 1 saved · .* targets \(2500 kcal/)).toBeVisible();

    const downloadPromise = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Export Full JSON' }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/^scalecal-backup-.*\.json$/);
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }
    const backupJson = Buffer.concat(chunks).toString('utf-8');
    const parsed = JSON.parse(backupJson) as {
      app: string;
      schemaVersion: number;
      mealEntries: Array<{ title: string }>;
      savedMeals: Array<{ name: string }>;
      foodItems: Array<{ name: string; barcode?: string }>;
      containers: Array<{ name: string; tareGrams: number }>;
      healthSyncOutbox: Array<{ id: string }>;
      dailyGoals: { calories: number; proteinG: number; carbsG: number; fatG: number };
      settings: {
        theme: string;
        autoLockMs: number;
        usdaApiKey: string;
        mealTimeWindows: { breakfastStart: number };
      };
    };
    expect(parsed.app).toBe('scalecal');
    expect(parsed.schemaVersion).toBe(2);
    expect(parsed.mealEntries.some((m) => m.title === 'My Whey Isolate')).toBe(true);
    expect(parsed.savedMeals.some((m) => m.name === 'Prep Chili')).toBe(true);
    expect(
      parsed.foodItems.some((f) => f.name === 'My Whey Isolate' && f.barcode === '088877766655'),
    ).toBe(true);
    expect(
      parsed.containers.some((c) => c.name === 'Glass Meal Box' && c.tareGrams === 310),
    ).toBe(true);
    expect(parsed.healthSyncOutbox.length).toBeGreaterThanOrEqual(1);
    expect(parsed.dailyGoals).toMatchObject({
      calories: 2500,
      proteinG: 190,
      carbsG: 260,
      fatG: 75,
    });
    expect(parsed.settings.theme).toBe('quartz');
    expect(parsed.settings.autoLockMs).toBe(5000);
    expect(parsed.settings.usdaApiKey).toBe('TEST_USDA_KEY_123');
    expect(parsed.settings.mealTimeWindows).toBeDefined();

    // 5) Mutate local state (Dark theme, 1900 kcal, 30s lock, clear USDA key, delete Prep Chili)
    await page.getByRole('button', { name: /Meals \(1\)/ }).click();
    await page.getByTitle('Delete saved meal').first().click();
    await expect(page.getByRole('button', { name: /Meals \(0\)/ })).toBeVisible();

    await page.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).click();
    await page.getByRole('button', { name: 'Dark', exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('data-glass-theme', 'obsidian');
    await page.locator('input[placeholder="2500"]').fill('1900');
    await page.getByRole('button', { name: 'Save Targets' }).click();
    await page.getByRole('button', { name: '30s (Default)' }).click();
    await page.getByRole('button', { name: 'Data', exact: true }).first().click();
    await page.locator('input[placeholder="DEMO_KEY"]').fill('');
    await page.getByRole('button', { name: 'Save Key', exact: true }).click();

    await page.getByRole('navigation').getByRole('button', { name: 'Data', exact: true }).click();
    await page.getByRole('button', { name: 'Backup', exact: true }).click();
    await page
      .locator('textarea[placeholder*="Paste ScaleCal backup JSON"]')
      .fill(backupJson);
    await expect(page.getByText('ScaleCal JSON Backup')).toBeVisible();
    await page.getByRole('button', { name: 'Replace All' }).click();
    await page.getByRole('button', { name: 'Import Now' }).click();

    // Confirm ALL state (data + targets + theme + auto-lock + USDA key) restored live
    await expect(page.locator('html')).toHaveAttribute('data-glass-theme', 'quartz');
    await expect(page.getByRole('button', { name: /Meals \(1\)/ })).toBeVisible();
    await page.getByRole('button', { name: /Meals \(1\)/ }).click();
    await expect(page.getByText('Prep Chili', { exact: true })).toBeVisible();

    await page.getByRole('navigation').getByRole('button', { name: 'Settings', exact: true }).click();
    await expect(page.locator('input[placeholder="2500"]')).toHaveValue('2500');
    await expect(page.locator('input[placeholder="190"]')).toHaveValue('190');
    await expect(page.locator('input[placeholder="260"]')).toHaveValue('260');
    await expect(page.locator('input[placeholder="75"]')).toHaveValue('75');
    await expect(page.getByText(/Current:.*5s/i).or(page.locator('input[placeholder="30"]'))).toBeVisible();
    await page.getByRole('button', { name: 'Bowls', exact: true }).click();
    await expect(page.getByText('Glass Meal Box')).toBeVisible();
    await page.getByRole('button', { name: 'Data', exact: true }).first().click();
    await expect(page.locator('input[placeholder="DEMO_KEY"]')).toHaveValue('TEST_USDA_KEY_123');

    await page.getByRole('navigation').getByRole('button', { name: 'Scale', exact: true }).click();
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();
  });

  test('assigns food to a rung immediately even if IndexedDB food caching stalls or card padding is tapped', async ({
    page,
  }) => {
    const scale = await installVirtualEsn00(page);
    await page.goto('/');

    // Connect virtual ESN00 scale and lock a 120g unassigned rung
    await page.getByRole('button', { name: 'Bluetooth' }).click();
    await scale.emitPlateau(120, 12, 110);
    await page.getByRole('button', { name: '+ Lock +120g' }).click();
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();

    // Inject a stalled IDBObjectStore.prototype.put for foodItems so any blocking await freezes permanently
    await page.evaluate(() => {
      const origPut = IDBObjectStore.prototype.put;
      (window as unknown as { __origIdbPut: typeof origPut }).__origIdbPut = origPut;
      IDBObjectStore.prototype.put = function (value: unknown, key?: IDBValidKey) {
        if (this.name === 'foodItems') {
          // Simulate a stuck/stalled IDB write that never fires onsuccess/onerror
          return {} as IDBRequest<IDBValidKey>;
        }
        return origPut.call(this, value, key);
      };
    });

    // Open Rungs sheet, assign food to the 120g rung with a barcode/cached item -> must NOT freeze!
    await page.getByRole('button', { name: /Rungs \(1\)/ }).click();
    await page.locator('[data-testid^="rung-row-"]').first().click();
    await page.getByRole('button', { name: 'Assign Food' }).click();

    // Force a barcode item match in local search by switching to Ask AI and pasting a JSON item (or picking any food)
    await page.locator('input[placeholder*="Search all DBs"]').fill('Chicken Breast');
    await page.getByRole('button', { name: /Chicken Breast, grilled\/cooked/i }).first().click();

    // Sheet must close immediately and rung must show 198 kcal (120g * 165/100) without freezing
    await expect(page.getByText('Assign Food to Rung (120g)')).toBeHidden();
    await expect(page.locator('[data-testid^="rung-row-"]').first()).toContainText('Chicken Breast');
    await expect(page.locator('[data-testid^="rung-row-"]').first()).toContainText('198 kcal');

    // Re-open picker for a second click (verifies selectingRef was never left stuck true!) and click card padding
    // Rung row remains expanded after assigning, so click Change Food directly
    await page.getByRole('button', { name: 'Change Food' }).click();
    await page.locator('input[placeholder*="Search all DBs"]').fill('Jasmine');
    const riceCard = page.locator('div.glass-btn', { hasText: 'White Jasmine Rice, cooked' }).first();
    const box = await riceCard.boundingBox();
    expect(box).not.toBeNull();
    // Click right inside the outer left padding edge of the card (dead-zone regression check)
    await page.mouse.click(box!.x + 4, box!.y + box!.height / 2);

    await expect(page.getByText('Assign Food to Rung (120g)')).toBeHidden();
    await expect(page.locator('[data-testid^="rung-row-"]').first()).toContainText('White Jasmine Rice');

    // Restore IDBObjectStore.prototype.put cleanly
    await page.evaluate(() => {
      IDBObjectStore.prototype.put = (window as unknown as { __origIdbPut: typeof IDBObjectStore.prototype.put }).__origIdbPut;
    });
  });
});
