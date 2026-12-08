/** Posts a tick every 100 ms. Worker timers keep running when the page is hidden (rAF stops, page timers get throttled). */
setInterval(() => postMessage(0), 100);
