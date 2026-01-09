# Street Sweeping Filter Fixes

## Issues Fixed

### Issue 1: Incomplete Style Restoration
**Problem**: When applying/removing filters, only `opacity` and `fillOpacity` were being set, leaving other style properties (color, weight) in incorrect states. This caused filtered features to appear with wrong colors or line widths.

**Fix**: Now properly restores the full base style from `getFeatureStyle()` for both visible and hidden features.

**Location**: `src/layers.js:399-431` (applyFilters method)

### Issue 2: Hover Effects Conflicting with Filters
**Problem**: When hovering over filtered-out features (opacity: 0), the mouseout event would restore the original style, making hidden features visible again.

**Fix**: Added `_isFiltered` flag to track filter state, and hover effects now respect this flag. Filtered features don't highlight on hover, and mouseout correctly restores the hidden state.

**Location**: `src/layers.js:280-300` (addFeatureInteractions method)

### Issue 3: Weekday Field Name Variations
**Problem**: The filtering logic only checked `props['weekday']`, but the actual data might use different field names like `WEEKDAY`, `day`, or `DAY`. This caused features with valid weekday data to be treated as if they had no data.

**Fix**: Added fallback checks for alternative field names (`WEEKDAY`, `day`, `DAY`) when the primary field isn't found.

**Location**: `src/layers.js:448-494` (matchesFilters method)

### Issue 4: Clear Filters Not Resetting State
**Problem**: When clearing filters, the `_isFiltered` flag wasn't being reset, potentially causing inconsistent behavior.

**Fix**: Now properly resets the `_isFiltered` flag when clearing filters.

**Location**: `src/layers.js:519-538` (clearFilters method)

## About Street Sides

### Streets with Different Cleaning Schedules on Each Side
This is **expected behavior** based on how San Francisco street sweeping data is structured:

- Each side of a street is represented as a separate LineString feature in the GeoJSON data
- If both sides have street cleaning but on different days, you should see two parallel lines with different colors
- If you only see one side, it likely means:
  1. Only one side has street cleaning data in the SF dataset
  2. The other side might be filtered out due to missing/invalid weekday data
  3. The data might genuinely only include one side for that location

### Streets with Missing Cleaning Info
Some streets may not show cleaning information even if you know they have schedules because:

1. **Missing weekday field**: The feature exists but has no `weekday`, `WEEKDAY`, `day`, or `DAY` field
2. **Data quality issues**: The SF Open Data portal data may be incomplete
3. **Recent changes**: The data might not reflect very recent schedule changes

To investigate specific streets, use the `debug-filters.html` tool to:
- Check if features exist for that street
- Verify what fields are present in the properties
- See if weekday data is missing or malformed

## Testing the Fixes

### Manual Testing Steps

1. **Clear cache first**:
   ```javascript
   localStorage.clear();
   location.reload();
   ```

2. **Test basic filtering**:
   - Enable Street Sweeping layer
   - Uncheck all days except Monday
   - Verify only Monday streets are visible (red colored)
   - Check that the feature count updates correctly

3. **Test filter toggling**:
   - With Monday-only filter active, toggle different days on/off
   - Verify colors change correctly (each day has a different color)
   - Verify line thickness stays consistent

4. **Test hover effects**:
   - With a filter active (e.g., Monday only)
   - Hover over visible streets - should highlight
   - Hover over filtered-out streets (other days) - should not highlight

5. **Test clear filters**:
   - Apply some filters
   - Click "Clear Filters" button
   - Verify all streets become visible again with correct styles

### Using the Debug Tool

Open `debug-filters.html` in your browser to:
- See the total number of street sweeping features
- View the property structure of the data
- Check which weekday field names are actually used
- Test the filtering logic against real data
- Find features with missing weekday data

## Expected Behavior After Fixes

- ✅ Filtering by day shows only streets cleaned on those days
- ✅ Feature colors match the day-of-week color scheme
- ✅ Feature count accurately reflects visible features
- ✅ Hover effects work only on visible features
- ✅ Clear filters fully restores original appearance
- ✅ Features with any weekday field variation are properly filtered
