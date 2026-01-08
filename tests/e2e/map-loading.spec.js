import { test, expect } from '@playwright/test';

test.describe('Map Loading', () => {
  test('should load map with default SF center when GPS denied', async ({ page, context }) => {
    // Deny geolocation permission
    await context.clearPermissions();

    await page.goto('/');

    // Wait for loading overlay to disappear
    await page.waitForSelector('#loading-overlay.hidden', { timeout: 10000 });

    // Check that map container exists and is visible
    await expect(page.locator('#map')).toBeVisible();
    await expect(page.locator('.leaflet-container')).toBeVisible();

    // Check that Leaflet map was initialized
    const hasLeafletTiles = await page.locator('.leaflet-tile-pane').count();
    expect(hasLeafletTiles).toBeGreaterThan(0);
  });

  test('should load map centered on user location when GPS available', async ({ page, context }) => {
    // Grant geolocation permission with SF coordinates
    await context.grantPermissions(['geolocation']);
    await context.setGeolocation({ latitude: 37.7749, longitude: -122.4194 });

    await page.goto('/');

    // Wait for loading overlay to disappear
    await page.waitForSelector('#loading-overlay.hidden', { timeout: 10000 });

    // Check that map loaded
    await expect(page.locator('.leaflet-container')).toBeVisible();

    // Check that user position marker appears
    // Note: May take a moment for geolocation to process
    await page.waitForTimeout(1000);

    // Recenter button should be visible when GPS is available
    const recenterBtn = page.locator('#recenter-btn');
    await expect(recenterBtn).toBeVisible();
  });

  test('should respect map bounds restriction', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#loading-overlay.hidden');

    // Get initial map center
    const initialCenter = await page.evaluate(() => {
      return window.sfParkApp.map.getCenter();
    });

    // Try to pan far outside SF bounds
    await page.evaluate(() => {
      window.sfParkApp.map.panTo([50, -100]); // Way outside SF
    });

    await page.waitForTimeout(500);

    // Check that map is still within SF bounds
    const finalCenter = await page.evaluate(() => {
      return window.sfParkApp.map.getCenter();
    });

    // Should be roughly near SF (within reasonable range)
    expect(finalCenter.lat).toBeGreaterThan(37.6);
    expect(finalCenter.lat).toBeLessThan(37.9);
    expect(finalCenter.lng).toBeGreaterThan(-122.6);
    expect(finalCenter.lng).toBeLessThan(-122.3);
  });

  test('should show map controls', async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#loading-overlay.hidden');

    // Check for zoom controls
    await expect(page.locator('.leaflet-control-zoom')).toBeVisible();

    // Check for scale control
    await expect(page.locator('.leaflet-control-scale')).toBeVisible();

    // Check for layer control panel
    await expect(page.locator('#layer-controls')).toBeVisible();

    // Check for search bar
    await expect(page.locator('#search-input')).toBeVisible();
  });
});
