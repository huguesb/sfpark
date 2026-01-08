import { test, expect } from '@playwright/test';

test.describe('Address Search', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#loading-overlay.hidden', { timeout: 10000 });
  });

  test('should show search results when typing', async ({ page }) => {
    const searchInput = page.locator('#search-input');
    const searchResults = page.locator('#search-results');

    // Type a query
    await searchInput.fill('Market Street');

    // Wait for debounce and results
    await page.waitForTimeout(500);

    // Search results should be visible
    await expect(searchResults).toBeVisible();

    // Should have at least one result
    const resultCount = await page.locator('.search-result').count();
    expect(resultCount).toBeGreaterThan(0);
  });

  test('should navigate to selected search result', async ({ page }) => {
    const searchInput = page.locator('#search-input');

    // Search for a specific address
    await searchInput.fill('City Hall San Francisco');
    await page.waitForTimeout(500);

    // Click first result
    await page.click('.search-result:first-child');

    // Search input should be cleared
    await expect(searchInput).toHaveValue('');

    // Search results should be hidden
    await expect(page.locator('#search-results')).not.toBeVisible();

    // Wait a moment for map to pan
    await page.waitForTimeout(500);

    // A search marker should appear on the map
    const hasSearchMarker = await page.evaluate(() => {
      return window.sfParkApp.uiController.searchMarker !== null &&
             window.sfParkApp.uiController.searchMarker !== undefined;
    });

    expect(hasSearchMarker).toBe(true);
  });

  test('should hide results when clicking outside', async ({ page }) => {
    const searchInput = page.locator('#search-input');
    const searchResults = page.locator('#search-results');

    // Type a query to show results
    await searchInput.fill('Market Street');
    await page.waitForTimeout(500);

    // Results should be visible
    await expect(searchResults).toBeVisible();

    // Click on the map (outside search)
    await page.click('#map');
    await page.waitForTimeout(200);

    // Results should be hidden
    await expect(searchResults).not.toBeVisible();
  });

  test('should handle no results gracefully', async ({ page }) => {
    const searchInput = page.locator('#search-input');
    const searchResults = page.locator('#search-results');

    // Search for something unlikely to exist
    await searchInput.fill('xyzabc123nonexistent');
    await page.waitForTimeout(800);

    // Results should be visible but show "no results"
    await expect(searchResults).toBeVisible();

    const resultText = await searchResults.textContent();
    expect(resultText.toLowerCase()).toContain('no results');
  });
});
