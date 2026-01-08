import { test, expect } from '@playwright/test';

test.describe('Layer Toggling', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#loading-overlay.hidden', { timeout: 10000 });
  });

  test('should toggle parking regulations layer', async ({ page }) => {
    // Click parking regulations checkbox
    await page.click('[data-layer="parkingRegulations"]');

    // Wait for layer to load
    await page.waitForTimeout(2000);

    // Check that features appear on map
    const hasFeatures = await page.evaluate(() => {
      return window.sfParkApp.layerManager.isLayerVisible('parkingRegulations');
    });

    expect(hasFeatures).toBe(true);

    // Check that feature count is displayed
    const countText = await page.locator('[data-count="parkingRegulations"]').textContent();
    expect(countText).toMatch(/\(\d+\)/);

    // Toggle off
    await page.click('[data-layer="parkingRegulations"]');

    // Check that layer is hidden
    const isStillVisible = await page.evaluate(() => {
      return window.sfParkApp.layerManager.isLayerVisible('parkingRegulations');
    });

    expect(isStillVisible).toBe(false);
  });

  test('should toggle parking meters layer with clustering', async ({ page }) => {
    // Click parking meters checkbox
    await page.click('[data-layer="parkingMeters"]');

    // Wait for layer to load
    await page.waitForTimeout(3000);

    // Check that layer is visible
    const isVisible = await page.evaluate(() => {
      return window.sfParkApp.layerManager.isLayerVisible('parkingMeters');
    });

    expect(isVisible).toBe(true);

    // Check for marker clusters
    const hasMarkerClusters = await page.locator('.marker-cluster').count();
    expect(hasMarkerClusters).toBeGreaterThan(0);

    // Feature count should be displayed
    const countText = await page.locator('[data-count="parkingMeters"]').textContent();
    expect(countText).toMatch(/\(\d+\)/);
  });

  test('should persist layer data in localStorage', async ({ page }) => {
    // Toggle parking regulations layer
    await page.click('[data-layer="parkingRegulations"]');
    await page.waitForTimeout(2000);

    // Check localStorage
    const hasCache = await page.evaluate(() => {
      const cache = localStorage.getItem('sfpark_parkingRegulations');
      return cache !== null;
    });

    expect(hasCache).toBe(true);

    // Check that cached data is valid JSON
    const cacheData = await page.evaluate(() => {
      const cache = localStorage.getItem('sfpark_parkingRegulations');
      try {
        JSON.parse(cache);
        return true;
      } catch {
        return false;
      }
    });

    expect(cacheData).toBe(true);
  });

  test('should load multiple layers simultaneously', async ({ page }) => {
    // Toggle multiple layers
    await page.click('[data-layer="parkingRegulations"]');
    await page.click('[data-layer="streetSweeping"]');

    // Wait for both to load
    await page.waitForTimeout(4000);

    // Check both are visible
    const bothVisible = await page.evaluate(() => {
      const reg = window.sfParkApp.layerManager.isLayerVisible('parkingRegulations');
      const sweep = window.sfParkApp.layerManager.isLayerVisible('streetSweeping');
      return reg && sweep;
    });

    expect(bothVisible).toBe(true);

    // Both should have feature counts
    const regCount = await page.locator('[data-count="parkingRegulations"]').textContent();
    const sweepCount = await page.locator('[data-count="streetSweeping"]').textContent();

    expect(regCount).toMatch(/\(\d+\)/);
    expect(sweepCount).toMatch(/\(\d+\)/);
  });
});
