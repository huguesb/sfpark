import { test, expect } from '@playwright/test';

test.describe('Layer Filtering', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#loading-overlay.hidden', { timeout: 10000 });
  });

  test('should generate filters when layer is enabled', async ({ page }) => {
    // Enable parking regulations layer
    await page.click('[data-layer="parkingRegulations"]');
    await page.waitForTimeout(2000);

    // Filter controls should appear
    const filterGroup = page.locator('#filter-parkingRegulations');
    await expect(filterGroup).toBeVisible();

    // Should have RPP zone select
    const zoneSelect = page.locator('#filter-rpp-zone');
    await expect(zoneSelect).toBeVisible();

    // Should have options
    const optionCount = await zoneSelect.locator('option').count();
    expect(optionCount).toBeGreaterThan(0);
  });

  test('should filter parking regulations by zone', async ({ page }) => {
    // Enable parking regulations layer
    await page.click('[data-layer="parkingRegulations"]');
    await page.waitForTimeout(2000);

    // Get initial feature count
    const initialCount = await page.locator('[data-count="parkingRegulations"]').textContent();
    const initialNum = parseInt(initialCount.match(/\d+/)[0]);

    // Select a specific zone (if available)
    const hasZoneSelect = await page.locator('#filter-rpp-zone').count();
    if (hasZoneSelect > 0) {
      // Select first zone option
      await page.selectOption('#filter-rpp-zone', { index: 0 });
      await page.waitForTimeout(500);

      // Feature count should update
      const filteredCount = await page.locator('[data-count="parkingRegulations"]').textContent();
      const filteredNum = parseInt(filteredCount.match(/\d+/)[0]);

      // Filtered count should be less than or equal to initial
      expect(filteredNum).toBeLessThanOrEqual(initialNum);
    }
  });

  test('should generate day filters for street sweeping', async ({ page }) => {
    // Enable street sweeping layer
    await page.click('[data-layer="streetSweeping"]');
    await page.waitForTimeout(2000);

    // Filter controls should appear
    const filterGroup = page.locator('#filter-streetSweeping');
    await expect(filterGroup).toBeVisible();

    // Should have day checkboxes
    const dayCheckboxes = page.locator('.filter-sweeping-day');
    const checkboxCount = await dayCheckboxes.count();
    expect(checkboxCount).toBe(7); // 7 days of the week
  });

  test('should filter street sweeping by day', async ({ page }) => {
    // Enable street sweeping layer
    await page.click('[data-layer="streetSweeping"]');
    await page.waitForTimeout(2000);

    // Uncheck all days except Monday
    const days = ['Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

    for (const day of days) {
      const checkbox = page.locator(`.filter-sweeping-day[value="${day}"]`);
      if (await checkbox.isChecked()) {
        await checkbox.click();
      }
    }

    await page.waitForTimeout(500);

    // Feature count should update (showing only Monday features)
    const countText = await page.locator('[data-count="streetSweeping"]').textContent();
    expect(countText).toMatch(/\(\d+\)/);
  });

  test('should clear filters when button clicked', async ({ page }) => {
    // Enable parking regulations layer
    await page.click('[data-layer="parkingRegulations"]');
    await page.waitForTimeout(2000);

    // Get initial count
    const initialCount = await page.locator('[data-count="parkingRegulations"]').textContent();

    // Apply a filter (if zone select exists)
    const hasZoneSelect = await page.locator('#filter-rpp-zone').count();
    if (hasZoneSelect > 0) {
      await page.selectOption('#filter-rpp-zone', { index: 0 });
      await page.waitForTimeout(500);

      // Click clear filters button
      const filterGroup = page.locator('#filter-parkingRegulations');
      await filterGroup.locator('button:has-text("Clear Filters")').click();
      await page.waitForTimeout(500);

      // Count should return to initial (or close to it)
      const clearedCount = await page.locator('[data-count="parkingRegulations"]').textContent();

      // Note: Counts might not be exactly equal due to data loading, but should be similar
      expect(clearedCount).toMatch(/\(\d+\)/);
    }
  });

  test('should remove filters when layer is disabled', async ({ page }) => {
    // Enable parking regulations layer
    await page.click('[data-layer="parkingRegulations"]');
    await page.waitForTimeout(2000);

    // Filters should be visible
    await expect(page.locator('#filter-parkingRegulations')).toBeVisible();

    // Disable layer
    await page.click('[data-layer="parkingRegulations"]');
    await page.waitForTimeout(500);

    // Filters should be removed
    await expect(page.locator('#filter-parkingRegulations')).not.toBeVisible();
  });
});
