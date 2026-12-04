# Haath ka Hunar shop

Online shop for handmade products and artificial jewellery. Customers order on the website and the order is sent on WhatsApp. Includes an admin panel and staff logins.

- **Shop:** `http://SERVER:8096/`
- **Admin and staff login:** `http://SERVER:8096/login`

No database or extra packages: everything is saved in one file, `store.json`, plus product photos, in the data folder.

## Install from the Unraid Apps tab

The image is published at `ghcr.io/bdlnaredi/shop:latest` every time `main` changes. The Unraid template is [`unraid/shop.xml`](unraid/shop.xml) in this repo. In the Unraid terminal run:

```
wget -O /boot/config/plugins/dockerMan/templates-user/my-Shop.xml https://raw.githubusercontent.com/bdlnaredi/shop/main/unraid/shop.xml
```

then in the Docker tab choose **Add Container** and pick **Shop** from the template list.

## Run on Unraid with Docker Compose

1. Get the code onto the server, in the Unraid terminal:
   ```
   cd /mnt/user/appdata
   git clone https://github.com/bdlnaredi/shop hunar-shop-src
   ```
2. Start it:
   ```
   cd /mnt/user/appdata/hunar-shop-src
   docker compose up -d --build
   ```
   To update later: `git pull` in that folder, then run the same command again. Your orders and settings are kept.
3. Open `http://UNRAID-IP:8096/login`. The first visit asks you to create the **admin account**.
4. Point a Cloudflare Tunnel public hostname (for example `shop.yourdomain`) at `http://UNRAID-IP:8096`. Once the shop is reached only over https, set `COOKIE_SECURE=1` in `docker-compose.yml` and run step 2 again.

Data lives in `/mnt/user/appdata/hunar-shop` (orders, settings, logins, photos). Back up that folder.

## Who can do what

| | Admin | Staff |
|---|---|---|
| See orders, change status, add tracking number | yes | yes |
| Mark products sold out / back in stock | yes | yes |
| Add or edit products, prices, photos, weights | yes | |
| Shipping charges (by weight, home state vs other states) | yes | |
| Shop name, WhatsApp number, UPI ID, payment methods, text | yes | |
| Add or remove logins, reset passwords | yes | |

## Shipping charges

Parcel weight = products' weights + packing weight, rounded up to the next slab.
Charge = first-slab price + extra-slab price for each slab after that.
Home state and all other states have separate prices. Set everything in **Admin > Shipping**; the page shows a table of what customers will pay.

## Forgot the admin password?

Stop the container, open `store.json` in the data folder, delete the user from `"users"` (or delete all users to see the first-time setup again), and start the container.
