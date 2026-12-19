import { expect, test } from '@playwright/test';
import { installVirtualEsn00 } from './helpers/mockEsn00Ble';

test.describe('Scale Auto-Shutoff Detection & Hands-Free Reconnect', () => {
  test('marks pill Off on auto-shutoff while keeping Today Meals visible, then auto-reconnects on power-on', async ({
    page,
  }) => {
    const scale = await installVirtualEsn00(page);
    await page.goto('/');

    // Connect scale and stream live weight
    await page.getByRole('button', { name: 'Bluetooth' }).click();
    await scale.emitWeight(142.5, true);
    await expect(page.getByRole('button', { name: '142.5g', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Auto', exact: true })).toBeVisible();

    // Trigger ESN00 auto-shutoff
    await scale.autoShutoff(true);

    // Top pill immediately reflects "Off", scale section collapses, Today's Meals stays visible
    await expect(page.getByRole('button', { name: 'Off' })).toBeVisible();
    await expect(page.getByText("Today's Meals (0)")).toBeVisible();
    await expect(page.getByRole('button', { name: 'Weight + Food' })).toBeVisible();

    // Power the scale back on -> automatic reconnect restores Scale Mode without clicking anything
    await page.waitForTimeout(800);
    await scale.powerOn();

    await expect(page.getByRole('button', { name: 'ESN00', exact: true })).toBeVisible({ timeout: 10_000 });
    await scale.emitWeight(85, true);
    await expect(page.getByRole('button', { name: '85.0g', exact: true })).toBeVisible();
    await expect(page.getByText('● Disconnected')).toHaveCount(0);
    await expect(page.getByText('● Stable').first()).toBeVisible();
  });

  test('auto-connects hands-free after page reload via getDevices + watchAdvertisements (aborting scan before GATT connect)', async ({
    page,
  }) => {
    const scale = await installVirtualEsn00(page, {
      persistPairing: true,
      requireWatchAdsBeforeConnect: true,
    });
    await page.goto('/');

    // Pair once manually so Chrome persists device grant
    await page.getByRole('button', { name: 'Bluetooth' }).click();
    await expect(page.getByRole('button', { name: 'ESN00', exact: true })).toBeVisible();

    // Reload page: app waits in watching_ads until an advertisement arrives, then aborts scan & connects
    await page.reload();
    const btBtn = page.getByRole('button', { name: 'Bluetooth' });
    await expect(btBtn).toBeVisible();
    await expect(btBtn).toHaveAttribute('title', /Looking for paired ESN00 scale/);

    await scale.emitAdvertisement();

    await expect(page.getByRole('button', { name: 'ESN00', exact: true })).toBeVisible({
      timeout: 10_000,
    });
    await scale.emitWeight(92.5, true);
    await expect(page.getByRole('button', { name: '92.5g', exact: true })).toBeVisible();

    // Verify Settings -> BLE displays getDevices count & connected status
    await page.getByRole('button', { name: 'Settings' }).click();
    await page.getByRole('button', { name: 'BLE', exact: true }).click();
    await expect(page.getByText('getDevices: yes (1)')).toBeVisible();
    await expect(page.getByText('connected', { exact: true }).first()).toBeVisible();
  });
});
