/* global self */
// Só mostra os alertas de pedido do painel; não guarda cache nem intercepta requisições.
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((tabs) => {
      const panel = tabs.find((tab) => new URL(tab.url).pathname.startsWith('/admin'));
      return panel ? panel.focus() : self.clients.openWindow('/admin/#/orders');
    }),
  );
});
