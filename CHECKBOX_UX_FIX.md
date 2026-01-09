# Checkbox UX Improvements

## Issues Fixed

### 1. Checkboxes Not Disabled During Data Loading

**Problem**: User could click layer checkboxes immediately on page load, before data was fetched.
- Clicking would show loading spinner for 2-5 seconds
- Poor UX - button appears broken or slow
- No visual indication that data is still loading

**Fix**:
1. All layer checkboxes start **disabled** (grayed out)
2. As each layer's data finishes loading, its checkbox is **enabled**
3. Clear visual feedback: gray = loading, clickable = ready

**Implementation** (`src/ui.js`):
```javascript
// On init: Disable all checkboxes
disableAllLayerCheckboxes() {
    const checkboxes = document.querySelectorAll('[data-layer]');
    checkboxes.forEach(checkbox => {
        checkbox.disabled = true;
        // Store checked state for later sync
        checkbox.dataset.pendingState = checkbox.checked ? 'true' : 'false';
    });
}

// When data loads: Enable checkbox
enableLayerCheckbox(layerName) {
    const checkbox = document.querySelector(`[data-layer="${layerName}"]`);
    if (checkbox) {
        checkbox.disabled = false;
        console.log(`✓ ${layerName} checkbox enabled`);
        // ... sync persisted state ...
    }
}
```

**DataLoader callback** (`src/dataLoader.js`):
```javascript
async prefetchAllLayers(onLayerReady = null) {
    const promises = layers.map(({ name, fetch }) =>
        fetch().then(() => {
            console.log(`✓ ${name} prefetched`);
            if (onLayerReady) {
                onLayerReady(name);  // Notify UI to enable checkbox
            }
        })
    );
}
```

**Main.js integration** (`src/main.js`):
```javascript
// Prefetch with callback to enable checkboxes progressively
app.dataLoader.prefetchAllLayers((layerName) => {
    app.uiController.enableLayerCheckbox(layerName);
});
```

### 2. Checkbox State Not Syncing on Reload

**Problem**: Browsers automatically restore checkbox state on page reload
- If user checked "Street Sweeping" and reloaded page
- Checkbox shows as checked (browser remembers)
- But layer doesn't actually display on map
- User has to uncheck and re-check to see layer

This is confusing - checkbox says it's on but nothing shows!

**Root Cause**:
- Browser restores form state (checkbox checked)
- App doesn't read checkbox state on init
- App only responds to `change` events (user clicks)

**Fix**: When enabling a checkbox after data loads, check if it was already checked and sync:

```javascript
enableLayerCheckbox(layerName) {
    const checkbox = document.querySelector(`[data-layer="${layerName}"]`);
    if (checkbox) {
        checkbox.disabled = false;

        // Check if checkbox was already checked (browser persistence)
        const wasPreviouslyChecked = checkbox.dataset.pendingState === 'true';
        if (wasPreviouslyChecked && checkbox.checked) {
            console.log(`Syncing persisted state for ${layerName} - enabling layer`);
            // Actually show the layer on the map
            this.layerManager.toggleLayer(layerName, true)
                .then(() => this.generateFiltersForLayer(layerName))
                .catch(error => {
                    console.error(`Failed to sync ${layerName}:`, error);
                    checkbox.checked = false;
                });
        }
    }
}
```

**How it works**:
1. On init: Store each checkbox's initial checked state in `dataset.pendingState`
2. When data loads: Check if checkbox is still checked
3. If yes: Automatically enable the layer on the map
4. Result: Checkbox state and map state stay in sync

## User Experience Flow

### Before (Confusing)

```
Page Load
├─ All checkboxes: clickable (but data not ready)
├─ User clicks "Street Sweeping"
│  └─ 3 second wait... finally loads
├─ User reloads page
├─ Checkbox shows checked (browser remembers)
└─ But map shows nothing! (not synced)
```

### After (Clear)

```
Page Load
├─ All checkboxes: grayed out (disabled)
├─ "Prefetching data layers..." in console
├─ After 1-2 sec: "✓ blueZones checkbox enabled"
├─ After 2-3 sec: "✓ parkingRegulations checkbox enabled"
├─ After 3-4 sec: "✓ streetSweeping checkbox enabled"
│  └─ If checkbox was checked before: layer auto-enables
└─ After 4-5 sec: All checkboxes enabled and ready!
```

User experience:
- **Visual feedback**: Gray = loading, clickable = ready
- **Progressive enhancement**: Checkboxes enable as data loads
- **Fast layers first**: Blue Zones enables before Street Sweeping
- **State sync**: Page reload maintains map state

## Console Output

### What You'll See

On page load:
```
Initializing SF Park application...
Map initialized
Data loader initialized
Layer manager initialized
UI controller initialized
Prefetching data layers in background...
✓ blueZones prefetched
✓ blueZones checkbox enabled
✓ parkingRegulations prefetched
✓ parkingRegulations checkbox enabled
✓ streetSweeping prefetched
✓ streetSweeping checkbox enabled
Syncing persisted state for streetSweeping - enabling layer
Offsetting 37878 street sweeping features...
✓ Offset 37123 features (98.0%)
✓ parkingMeters prefetched
✓ parkingMeters checkbox enabled
✓ All data layers prefetched
```

Notice:
1. Checkboxes enable progressively (smaller datasets first)
2. If checkbox was checked on reload, layer auto-enables
3. Clear logging shows what's happening

## Technical Details

### State Management

**Problem**: Browser form state vs. application state
- Browser: Remembers checkbox checked/unchecked
- App: Remembers which layers are on the map
- These can get out of sync

**Solution**: Store pending state and sync when data loads
```javascript
// On init
checkbox.dataset.pendingState = checkbox.checked ? 'true' : 'false';

// When data loads
if (checkbox.dataset.pendingState === 'true' && checkbox.checked) {
    // Both browser and current state say "checked" - sync with map
    this.layerManager.toggleLayer(layerName, true);
}
```

### Progressive Enhancement

Checkboxes enable in order of data load completion:
1. Fastest APIs first (Blue Zones ~1-2 sec)
2. Medium APIs next (Regulations ~2-3 sec)
3. Large APIs last (Street Sweeping ~3-5 sec)

This gives user something to interact with quickly, rather than waiting for all data.

### Error Handling

If data fetch fails:
- Checkbox stays disabled
- Console shows warning
- User sees grayed-out checkbox = not available
- Other layers still work

If sync fails:
- Checkbox unchecks itself
- Error logged to console
- User can manually retry

## Accessibility

**Disabled state**:
- `disabled` attribute properly set
- Screen readers announce "disabled"
- Gray styling provides visual cue
- Clear `:disabled` CSS styling

**Keyboard navigation**:
- Disabled checkboxes skip in tab order
- When enabled, keyboard works normally
- Focus styles remain clear

## Browser Compatibility

**Form state persistence**:
- All modern browsers restore checkbox state
- Supported: Chrome, Firefox, Safari, Edge
- Works with page refresh, navigation, session restore

**Progressive loading**:
- Uses standard `disabled` attribute
- Standard DOM manipulation
- No special browser features required

## CSS Considerations

Ensure disabled styling is visible:

```css
input[type="checkbox"]:disabled {
    opacity: 0.5;
    cursor: not-allowed;
}

input[type="checkbox"]:disabled + span {
    opacity: 0.5;
    color: #999;
}
```

This provides clear visual feedback that checkbox is not yet ready.

## Testing

### Test Checkbox Disabling

1. Open page with Network tab throttled to "Slow 3G"
2. Observe checkboxes start grayed out
3. Watch them enable one-by-one as data loads
4. Faster APIs enable first

### Test State Persistence

1. Enable Street Sweeping layer
2. Verify it shows on map
3. Reload page (Ctrl+R)
4. Checkbox should still be checked
5. After data loads (~3 sec), layer should automatically appear
6. No need to manually toggle

### Test Partial Load

1. Open page
2. Quickly click a checkbox while still grayed out
3. Nothing should happen (disabled)
4. Wait for data to load
5. Checkbox enables
6. Now clicking works

## Files Modified

1. **`src/ui.js`**:
   - Line 27: Call `disableAllLayerCheckboxes()` on init
   - Lines 95-131: Added `disableAllLayerCheckboxes()` and `enableLayerCheckbox()` methods

2. **`src/dataLoader.js`**:
   - Lines 311-335: Modified `prefetchAllLayers()` to accept callback
   - Callback fired when each layer completes loading

3. **`src/main.js`**:
   - Lines 61-65: Moved prefetch call after UI init
   - Pass callback to enable checkboxes as data loads

4. **`index.html`**:
   - Line 114: Updated cache buster `?v=4`

## Future Enhancements

### Loading Indicator Per Layer

Show individual progress:
```html
<label>
    <input type="checkbox" data-layer="streetSweeping">
    <span>Street Cleaning</span>
    <span class="loading-spinner" style="display: none;">⏳</span>
</label>
```

### Retry Failed Loads

If a layer fails to load, show retry button:
```javascript
if (fetchError) {
    checkbox.disabled = true;
    checkbox.parentElement.insertAdjacentHTML('beforeend',
        '<button onclick="retryLoad(\'streetSweeping\')">Retry</button>'
    );
}
```

### Estimated Load Time

Show how long until ready:
```
Street Cleaning (loading... ~3s)
```

## Summary

| Issue | Before | After |
|-------|--------|-------|
| Checkboxes during load | Clickable (but not ready) | Grayed out (clear feedback) |
| First click experience | 3-5 sec wait | Instant (prefetched) |
| Page reload state sync | Broken (out of sync) | Perfect (auto-syncs) |
| User confusion | High (why not working?) | Low (clear visual state) |
| Progressive loading | No (all or nothing) | Yes (enable as ready) |

**Result**: Clear, responsive, and predictable UI behavior!
