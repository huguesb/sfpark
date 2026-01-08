import { test, expect } from '@playwright/test';

test.describe('Geolocation Features', () => {
  test('should show recenter button when GPS is available', async ({ page, context }) => {
    // Grant geolocation permission
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 37.7749, longitude: -122.4194 });

    await page.goto('/');
    await page.waitForSelector('#loading-overlay.hidden', { timeout: 10000 });

    // Wait for geolocation to process
    await page.waitForTimeout(1000);

    // Recenter button should be visible
    const recenterBtn = page.locator('#recenter-btn');
    await expect(recenterBtn).toBeVisible();
  });

  test('should recenter map when recenter button clicked', async ({ page, context }) => {
    // Grant geolocation permission
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 37.7749, longitude: -122.4194 });

    await page.goto('/');
    await page.waitForSelector('#loading-overlay.hidden');
    await page.waitForTimeout(1000);

    // Pan the map away from user location
    await page.evaluate(() => {
      window.sfParkApp.map.panTo([37.7900, -122.4000]);
    });

    await page.waitForTimeout(500);

    // Click recenter button
    await page.click('#recenter-btn');
    await page.waitForTimeout(500);

    // Map should be recentered near original location
    const center = await page.evaluate(() => {
      return window.sfParkApp.map.getCenter();
    });

    // Should be close to the user location
    expect(Math.abs(center.lat - 37.7749)).toBeLessThan(0.01);
    expect(Math.abs(center.lng - -122.4194)).toBeLessThan(0.01);
  });

  test('should show user position marker', async ({ page, context }) => {
    // Grant geolocation permission
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 37.7749, longitude: -122.4194 });

    await page.goto('/');
    await page.waitForSelector('#loading-overlay.hidden');
    await page.waitForTimeout(1000);

    // Check that user marker exists
    const hasUserMarker = await page.evaluate(() => {
      return window.sfParkApp.geolocation &&
             window.sfParkApp.geolocation.userMarker !== null;
    });

    expect(hasUserMarker).toBe(true);

    // Check that marker is on the map
    const markerOnMap = await page.evaluate(() => {
      const marker = window.sfParkApp.geolocation.userMarker;
      return window.sfParkApp.map.hasLayer(marker);
    });

    expect(markerOnMap).toBe(true);
  });

  test('should not show recenter button when GPS denied', async ({ page, context }) => {
    // Deny geolocation permission
    await context.clearPermissions();

    await page.goto('/');
    await page.waitForSelector('#loading-overlay.hidden');
    await page.waitForTimeout(1000);

    // Recenter button should be hidden
    const recenterBtn = page.locator('#recenter-btn');
    await expect(recenterBtn).not.toBeVisible();
  });
});
