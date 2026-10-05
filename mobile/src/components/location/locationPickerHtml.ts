/**
 * THE MAP A PERSON PICKS A POINT ON.
 *
 * Leaflet and OpenStreetMap inside a WebView — the same stack both Store
 * Locators already use, for the same reasons: `react-native-webview` is the
 * only dependency, it needs no provider key, and it cannot be broken by a
 * billing account lapsing. The locator DISPLAYS points; this one RETURNS one.
 *
 * HOW THE POINT COMES BACK. Every change posts
 * `{"type":"PICK","latitude":n,"longitude":n}` to React Native. There is no
 * "done" message: the field keeps the latest pick and the sheet's own button
 * confirms it, so a map that fails to load cannot strand a person who has
 * already dragged the pin where they want it.
 *
 * THREE WAYS TO MOVE THE PIN, because people reach for different ones:
 * tapping the map, dragging the marker, and the locate button which uses the
 * coordinates React Native passes in rather than the browser's geolocation —
 * the WebView would have to ask for its own permission, and the app has
 * already asked for that one.
 *
 * IT OPENS WHERE THE CONVERSATION IS. An existing pick, else the device's
 * position, else the centre of the operating area — never 0,0, which is in
 * the Atlantic and reads as a bug.
 */

export interface PickerCoords {
  latitude: number;
  longitude: number;
}

/**
 * Where the map starts when nothing else is known.
 *
 * Ratnagiri, Maharashtra — where Swachham operates. A default has to be
 * SOMEWHERE, and a map opening on the right district means the first pick is
 * a short drag rather than a hunt across a continent.
 */
export const DEFAULT_MAP_CENTRE: PickerCoords = { latitude: 16.9902, longitude: 73.3120 };

export function buildLocationPickerHtml(
  initial: PickerCoords,
  /** True when `initial` is a real pick rather than a fallback centre. */
  hasPick: boolean
): string {
  const payload = JSON.stringify({ initial, hasPick });

  return `<!DOCTYPE html><html><head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no" />
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<style>
  html, body, #map { margin: 0; padding: 0; height: 100%; width: 100%; background: #F8FFF9; }
  #fallback { display: none; padding: 16px; font: 14px -apple-system, Roboto, Helvetica, Arial, sans-serif; color: #6B7280; }
  #hint {
    position: absolute; left: 50%; transform: translateX(-50%); top: 10px; z-index: 1000;
    background: rgba(17,24,39,.82); color: #fff; padding: 7px 12px; border-radius: 16px;
    font: 600 12px -apple-system, Roboto, Helvetica, Arial, sans-serif; pointer-events: none;
    max-width: 88%; text-align: center;
  }
</style>
</head><body>
<div id="map"></div>
<div id="hint">Tap the map or drag the pin to your exact location</div>
<div id="fallback">
  The map could not be loaded. Close this and type the latitude and longitude instead.
</div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
  (function () {
    var data = ${payload};

    function send(obj) {
      if (window.ReactNativeWebView) {
        window.ReactNativeWebView.postMessage(JSON.stringify(obj));
      }
    }

    function fail() {
      document.getElementById('map').style.display = 'none';
      document.getElementById('hint').style.display = 'none';
      document.getElementById('fallback').style.display = 'block';
      send({ type: 'MAP_ERROR' });
    }

    if (typeof L === 'undefined') { fail(); return; }

    try {
      var start = [data.initial.latitude, data.initial.longitude];
      // Close in on a known pick; wider when the centre is only a guess, so
      // the place being looked for is somewhere on screen.
      var map = L.map('map', { zoomControl: true }).setView(start, data.hasPick ? 17 : 12);

      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; OpenStreetMap contributors'
      }).addTo(map);

      var marker = L.marker(start, { draggable: true }).addTo(map);

      function publish(latlng) {
        // Six decimals is about 11 cm — far finer than a doorway, and short
        // enough that the two fields stay readable.
        send({
          type: 'PICK',
          latitude: Number(latlng.lat.toFixed(6)),
          longitude: Number(latlng.lng.toFixed(6))
        });
      }

      // Only announce a starting point that is a real pick. A fallback
      // centre must not quietly become the answer for someone who opened
      // the map and closed it again.
      if (data.hasPick) publish(marker.getLatLng());

      marker.on('dragend', function () { publish(marker.getLatLng()); });
      map.on('click', function (e) {
        marker.setLatLng(e.latlng);
        publish(e.latlng);
      });

      // React Native sends the device position here rather than the WebView
      // asking for geolocation itself, which would be a second permission
      // prompt for something the app has already been granted.
      window.swachhamGoTo = function (lat, lng) {
        var point = L.latLng(lat, lng);
        marker.setLatLng(point);
        map.setView(point, 17);
        publish(point);
      };

      send({ type: 'MAP_READY' });
    } catch (e) {
      fail();
    }
  })();
</script>
</body></html>`;
}
