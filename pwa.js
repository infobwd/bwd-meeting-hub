/* Registers the BWD Meeting Hub service worker so the site can be installed
 * as an app (Safari: File > Add to Dock, Chrome/Edge: Install). Safe to load
 * on any page; does nothing where service workers are unavailable. */
(function(){
  if(!("serviceWorker" in navigator))return;
  if(location.protocol!=="https:"&&location.hostname!=="localhost"&&location.hostname!=="127.0.0.1")return;
  window.addEventListener("load",function(){
    navigator.serviceWorker.register("./sw.js",{scope:"./"}).catch(function(error){
      console.warn("BWD Meeting Hub: service worker registration failed",error);
    });
  });
})();
