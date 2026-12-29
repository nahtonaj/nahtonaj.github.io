import { expect, test } from '@playwright/test';
import { installVirtualEsn00 } from './helpers/mockEsn00Ble';

test.describe('Scale Mode: Macro Remainders, Configurable 30s Auto-Lock, Non-Clearing Save & Lift-Off Dips', () => {
  test('shows macro remainders, enforces 30s default auto-lock with manual lock & config, and keeps weighed state on save', async ({
    page,
  }) => {
    test.setTimeout(60_000);
    const scale = await installVirtualEsn00(page);
    await page.goto('/');

    // Macro remainders visible for Calories, Protein, Carbs, Fats before logging
    await expect(page.getByText('2,200 left')).toBeVisible();
    await expect(page.getByText('165g left')).toBeVisible();
    await expect(page.getByText('220g left')).toBeVisible();
    await expect(page.getByText('70g left')).toBeVisible();

    // Log a manual 100g Chicken Breast (165 kcal, 31g P, 0g C, 3.6g F) and check updated remainders
    await page.getByRole('button', { name: 'Weight + Food' }).click();
    await page.getByRole('button', { name: /Chicken Breast, grilled\/cooked/i }).first().click();
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();
    await expect(page.getByText('2,035 left')).toBeVisible();
    await expect(page.getByText('134g left')).toBeVisible();

    // Connect virtual ESN00 via the single top Bluetooth pill
    const btPill = page.getByRole('button', { name: 'Bluetooth' });
    await expect(btPill).toHaveCount(1);
    await btPill.click();

    // Verify top row controls & single Bluetooth pill
    await expect(page.getByRole('button', { name: 'ESN00' })).toHaveCount(1);
    await expect(page.getByRole('button', { name: '+ Scale' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Auto', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tare', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reset scale session' })).toBeVisible();

    // Today's Meals stays visible in Scale Mode
    await expect(page.getByText("Today's Meals (1)")).toBeVisible();

    // Default 30s auto-lock applies to initial 200g placement too (NO 800ms fast-lock special case)
    await scale.emitPlateau(200, 12, 110);
    await expect(page.getByText(/Auto-locking in/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Rungs \(0\)/ })).toBeVisible();
    await page.getByRole('button', { name: '+ Lock +200g' }).click();
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();
    await expect(page.locator('[data-testid^="primary-rung-row-"]').first()).toContainText('+200g');

    // User can pick single merged Base / Packaging or Food per rung
    await page.getByRole('button', { name: /Rungs \(1\)/ }).click();
    await page.locator('[data-testid^="rung-row-"]').first().click();
    await expect(page.getByRole('button', { name: 'Base / Packaging (0 kcal)' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Packaging (0 kcal)', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Assign Food' })).toBeVisible();
    await page.getByRole('button', { name: 'Base / Packaging (0 kcal)' }).click();
    await expect(page.locator('[data-testid^="rung-row-"]').first()).toContainText('Base / Packaging (200g)');
    await page.getByRole('button', { name: 'Close Scale Rungs (1)' }).click();

    // Default 30s auto-lock: +100g pour (300g) shows countdown without premature auto-lock
    await scale.emitPlateau(300, 12, 110);
    await expect(page.getByText(/Auto-locking in/)).toBeVisible();
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();

    // Manual + Lock +100g locks immediately even during the 30s auto-lock countdown
    await page.getByRole('button', { name: '+ Lock +100g' }).click();
    await expect(page.getByRole('button', { name: /Rungs \(2\)/ })).toBeVisible();

    // Configure Auto-Lock Delay to 1s in Settings -> verify weighing state persists across tab switch & live engine picks up 1s
    await page.getByRole('button', { name: 'Settings' }).click();
    await expect(page.getByRole('heading', { name: 'Scale Auto-Lock Delay' })).toBeVisible();
    await page.getByRole('button', { name: '30s (Default)' }).waitFor();
    await page.getByRole('button', { name: '1s', exact: true }).click();
    await page.getByRole('button', { name: 'Scale', exact: true }).click();

    // Switching tabs MUST NOT clear weighing state
    await expect(page.getByRole('button', { name: /Rungs \(2\)/ })).toBeVisible();

    // Check FoodPicker 4 tabs are pure icons, hide serving suggestions on scale, and Barcode icon auto-opens camera modal
    await page.getByRole('button', { name: /Next Lock Food/i }).click();
    for (const label of ['Search', 'Barcode', 'Ask AI', 'Custom']) {
      const iconTab = page.getByRole('button', { name: label, exact: true });
      await expect(iconTab).toBeVisible();
      await expect(iconTab).toHaveText('');
    }
    await expect(page.getByRole('button', { name: /1 srv \(/ })).toHaveCount(0);
    await page.getByRole('button', { name: 'Barcode', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Scan Product Barcode' })).toBeVisible();
    await page.locator('.lucide-x').last().locator('..').click();
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await page.getByRole('button', { name: 'Close', exact: true }).click();

    // Synced Reset at 300g (with 2 rungs locked) keeps live weight synced with scale & clears rungs without divergence
    await page.getByRole('button', { name: 'Reset scale session' }).click();
    await expect(page.getByRole('button', { name: '300.0g', exact: true })).toBeVisible();
    await expect(page.getByText('Synced 300g')).toBeVisible();
    await expect(page.getByRole('button', { name: /Rungs \(0\)/ })).toBeVisible();

    // Same 300g stream emits NO phantom +300g rung
    await scale.emitPlateau(300, 12, 110);
    await expect(page.getByRole('button', { name: /Rungs \(0\)/ })).toBeVisible();

    // Pouring +80g (380g) locks +80g cleanly
    await scale.emitPlateau(380, 12, 110);
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();
    await expect(page.locator('[data-testid^="primary-rung-row-"]').first()).toContainText('+80g');

    // Reset at 380g then remove old bowl -> re-anchors smoothly at 0.0g with Rungs (0)
    await page.getByRole('button', { name: 'Reset scale session' }).click();
    await scale.emitWeight(0, true);
    await expect(page.getByRole('button', { name: '0.0g', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Rungs \(0\)/ })).toBeVisible();

    // Pre-select Chicken Breast (165 kcal/100g) and verify SET_NUTRITION scales proportionally with live weight
    await page.getByRole('button', { name: /Next Lock Food/i }).click();
    await page.getByRole('button', { name: /Chicken Breast, grilled\/cooked/i }).first().click();

    await scale.clearWrites();
    await scale.emitPlateau(200, 12, 110);
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();

    const nutritionCaloriesSent = await page.evaluate(() => {
      const writes = (
        window as unknown as { __e2eScale: { getWrites: () => number[][] } }
      ).__e2eScale.getWrites();
      const flat: number[] = [];
      const kcalValues: number[] = [];
      for (const chunk of writes) {
        if (chunk[0] === 0xfe && chunk[1] === 0xef && chunk[4] === 0xc2) {
          flat.length = 0;
          flat.push(...chunk);
        } else if (flat.length > 0 && flat.length < 43) {
          flat.push(...chunk);
        }
        if (flat.length === 43) {
          const kcal = ((flat[6] << 16) | (flat[7] << 8) | flat[8]) / 10;
          if (kcal > 0) kcalValues.push(kcal);
          flat.length = 0;
        }
      }
      return kcalValues;
    });
    // 200g * 165 kcal/100g = 330.0 kcal (MUST be proportional to weight, NOT 165)
    expect(nutritionCaloriesSent).toContain(330);

    // App Tare button sends SET_TARE (0xC1 0x01 0x00 0xC2) withResponse WITHOUT colliding SET_NUTRITION, zeroes scale, and restarts ladder
    await scale.clearWrites();
    await page.getByRole('button', { name: 'Tare', exact: true }).click();
    await expect(page.getByText('Tared · 0.0g')).toBeVisible();
    const tareEvents = await scale.getWriteEvents();
    expect(
      tareEvents.some(
        (w) =>
          w.method === 'withResponse' &&
          w.bytes.length === 8 &&
          w.bytes[4] === 0xc1 &&
          w.bytes[6] === 0x00 &&
          w.bytes[7] === 0xc2,
      ),
    ).toBe(true);
    expect(tareEvents.some((w) => w.bytes[4] === 0xc2)).toBe(false);

    // Next Lock Food auto-clears after weighing a food on a rung (no manual X click needed!)
    await expect(page.getByRole('button', { name: /Next Lock Food/i })).toBeVisible();
    await expect(page.getByTitle('Reset to Ask After Lock')).toHaveCount(0);
    await scale.emitPlateau(90, 12, 110);
    await expect(page.getByRole('button', { name: /Rungs \(2\)/ })).toBeVisible();
    await expect(page.locator('[data-testid^="primary-rung-row-"]').nth(1)).toContainText('Added +90g');

    // Hardware manual tare clears unassigned initial bowl cleanly
    await page.getByRole('button', { name: 'Reset scale session' }).click();
    await scale.emitWeight(0, true);
    await scale.emitPlateau(200);
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();
    await scale.emitTare(true);
    await expect(page.getByRole('button', { name: /Rungs \(0\)/ })).toBeVisible();

    await page.getByRole('button', { name: 'Reset scale session' }).click();
    await scale.emitWeight(0, true);
    await expect(page.getByRole('button', { name: 'Auto', exact: true })).toBeVisible();

    // 0) Auto mode bowl-lift BEFORE locking direction: place 200g bowl -> take off (0g) -> put back 350g -> locks +150g (NOT +350g)
    await scale.emitPlateau(200);
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();
    await scale.emitPlateau(0, 6, 100);
    await expect(page.getByText('Bowl Lifted').first()).toBeVisible();
    await scale.emitPlateau(350, 12, 110);
    await expect(page.getByRole('button', { name: 'Auto +' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Rungs \(2\)/ })).toBeVisible();
    await expect(page.locator('[data-testid^="primary-rung-row-"]').nth(1)).toContainText('+150g');

    await page.getByRole('button', { name: 'Reset scale session' }).click();
    await scale.emitWeight(0, true);
    await expect(page.getByRole('button', { name: 'Auto', exact: true })).toBeVisible();

    // 1) Auto -> Add (+) lock at configured 1s delay (first placement = Rung 1)
    await scale.emitPlateau(200);
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();

    await scale.emitPlateau(300, 12, 110);
    await expect(page.getByRole('button', { name: 'Auto +' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Rungs \(2\)/ })).toBeVisible();

    // Dropping 40g in locked Auto + does not add a remove rung
    await scale.emitPlateau(260, 12, 110);
    await expect(page.getByRole('button', { name: /Rungs \(2\)/ })).toBeVisible();

    // Lifting bowl to 0g suspends and returning +60g (320g) adds Rung 3
    await scale.emitPlateau(0, 6, 100);
    await expect(page.getByText('Bowl Lifted').first()).toBeVisible();
    await scale.emitPlateau(320, 12, 110);
    await expect(page.getByRole('button', { name: /Rungs \(3\)/ })).toBeVisible();

    // Open Rungs sheet, mark Rung 1 as Base (0 kcal), tap Rung 2 to assign food, and save meal WITHOUT closing sheet or clearing weighed rungs
    await page.getByRole('button', { name: /Rungs \(3\)/ }).click();
    await expect(page.getByText('Scale Rungs (3)')).toBeVisible();
    // Resting rung card has no cluttered Assign/Remove buttons until tapped
    await expect(page.getByRole('button', { name: 'Assign Food' })).toHaveCount(0);

    await page.locator('[data-testid^="rung-row-"]').nth(0).click();
    await page.getByRole('button', { name: 'Base / Packaging (0 kcal)' }).click();

    await page.locator('[data-testid^="rung-row-"]').nth(1).click();
    await page.getByRole('button', { name: 'Assign Food' }).first().click();
    await page.locator('input[placeholder*="Search all DBs"]').fill('Jasmine');
    // Scale mode picker must NOT offer "1 srv (...)" suggested serving shortcut
    await expect(page.getByRole('button', { name: /1 srv \(/ })).toHaveCount(0);
    await page.getByRole('button', { name: /White Jasmine Rice, cooked/i }).first().click();

    // Assigned rung shows per-rung calories & macros cleanly
    await expect(page.locator('[data-testid^="rung-row-"]').nth(1)).toContainText('130 kcal');
    await page.getByRole('button', { name: 'Log (1)' }).last().click();

    // Rungs sheet stays OPEN, weighed rungs remain intact, button becomes "Saved", and Today's Meals updates without double-counting
    await expect(page.getByText('Scale Rungs (3)')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Saved' }).last()).toBeVisible();
    await page.getByRole('button', { name: 'Close Scale Rungs (3)' }).click();
    await expect(page.getByText('Scale Rungs (3)')).toBeHidden();

    await expect(page.getByText("Today's Meals (2)")).toBeVisible();
    await expect(page.locator('[data-testid^="meal-row-"]').first()).toContainText(
      'White Jasmine Rice, cooked',
    );
    await expect(page.locator('[data-testid^="primary-rung-row-"]').nth(1)).toContainText('130 kcal');
    await expect(page.getByRole('button', { name: /^Rungs \(3\)/ })).toBeVisible();
    // Chicken 165 + 100g Rice 130 = 295 kcal consumed (NO double count!) -> 1,905 left
    await expect(page.getByText('1,905 left')).toBeVisible();

    // 2) Reset unlocked -> place 650g stack -> lift-off (−140g) converts 650g to Stack baseline & measures put-back dips
    await page.getByRole('button', { name: 'Reset scale session' }).click();
    await scale.emitWeight(0, true);
    await expect(page.getByRole('button', { name: 'Auto', exact: true })).toBeVisible();
    await expect(page.getByText('1,905 left')).toBeVisible();

    await scale.emitPlateau(650);
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();

    // Lift 140g off -> converts 650g placement to Stack 650g, locks Auto − and Rungs (1) (-140g)
    await scale.emitPlateau(510, 12, 110);
    await expect(page.getByRole('button', { name: 'Auto −' })).toBeVisible();
    await expect(page.getByText('Stack 650g')).toBeVisible();
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();

    // Put item back to 650g -> re-anchors smoothly without cancelling Rung 1 or creating an add rung
    await scale.emitPlateau(650, 16, 110);
    await expect(page.getByRole('button', { name: '650.0g', exact: true })).toBeVisible();
    await expect(page.getByText('● Stable').first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Auto −' })).toBeVisible();

    // Lift next 80g dip (650g -> 570g) -> Rungs (2)
    await scale.emitPlateau(570, 12, 110);
    await expect(page.getByRole('button', { name: /Rungs \(2\)/ })).toBeVisible();
  });

  test('probes alternate SET_TARE 0x01 polarity when 0x00 is ignored, and avoids spoofing 0g when remote tare is ignored', async ({
    page,
  }) => {
    test.setTimeout(45_000);
    const scale = await installVirtualEsn00(page);
    await page.goto('/');

    await page.getByRole('button', { name: 'Bluetooth' }).click();
    await scale.emitPlateau(180);
    await page.getByRole('button', { name: '+ Lock +180g' }).click();
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();

    // 1) If hardware ignores remote tare, app MUST NOT spoof 0.0g or lose sync
    await scale.setTareBehavior('ignore');
    await scale.clearWrites();
    await page.getByRole('button', { name: 'Tare', exact: true }).click();
    await expect(page.getByText('Scale did not tare remotely').first()).toBeVisible();
    await expect(page.getByRole('button', { name: '180.0g', exact: true })).toBeVisible();

    await scale.emitPlateau(180, 10, 110);
    await expect(page.getByRole('button', { name: /Rungs \(1\)/ })).toBeVisible();

    // 2) If firmware uses alternate 0x01 payload polarity, setTare auto-probes 0x00 -> 0x01 and zeroes
    await scale.setTareBehavior('0x01');
    await scale.clearWrites();
    await page.getByRole('button', { name: 'Tare', exact: true }).click();
    await expect(page.getByText('Tared to 0.0g — ready to weigh.')).toBeVisible();
    await expect(page.getByRole('button', { name: '0.0g', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: /Rungs \(0\)/ })).toBeVisible();
    const events = await scale.getWriteEvents();
    expect(
      events.some(
        (w) =>
          w.method === 'withResponse' &&
          w.bytes.length === 8 &&
          w.bytes[4] === 0xc1 &&
          w.bytes[6] === 0x01 &&
          w.bytes[7] === 0xc3,
      ),
    ).toBe(true);

    // 3) BLE Packet Inspector attaches live to active ESN00 connection and shows TX/RX frames + Tare diagnostics
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'BLE', exact: true }).click();
    await expect(page.getByText(/Attached to Etekcity Nutrition Scale/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tare 0x00 (Resp)' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Tare 0x01 (Resp)' })).toBeVisible();
    await expect(page.getByText(/SET_TARE: 0x01 \(withResponse\)/).first()).toBeVisible();
  });
});
