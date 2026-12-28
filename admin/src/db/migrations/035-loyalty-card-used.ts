import type { Migration } from "./migration";

/**
 * **La tarjeta de sellos que gastó esta cuenta** (`appointment_finance.loyalty_card_id`).
 *
 * Regla de la dueña (2026-12-27): la visita que sigue a una tarjeta llena
 * **gasta el premio**, se use o no el 15 %. Si ganó otra promo, el 15 % se
 * pierde. Esa visita no le pone sello a ninguna tarjeta (el CRM se la cuenta a
 * la tarjeta canjeada) y le emite la Golden Rosé con sus 2 sellos de regalo.
 *
 * Antes "ya se usó" se leía del sello de esa visita en la tarjeta nueva. Sin
 * sello, hay que guardarlo: el id en Stampee de la tarjeta que esta cuenta
 * gastó. `null` = ninguna. Sin FK (Stampee es otro servicio).
 *
 * Idempotente como el resto del set: el `ALTER` corre solo si la columna
 * todavía no está.
 */
export const migration: Migration = {
  id: "035-loyalty-card-used",
  description: "La tarjeta de sellos que gastó cada cuenta (appointment_finance.loyalty_card_id)",
  statements: [
    `SET @add_finance_loyalty_card := (
       SELECT IF(
         COUNT(*) = 0,
         'ALTER TABLE appointment_finance ADD COLUMN loyalty_card_id VARCHAR(64) NULL',
         'SELECT 1'
       )
       FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE()
         AND TABLE_NAME = 'appointment_finance'
         AND COLUMN_NAME = 'loyalty_card_id'
     )`,
    `PREPARE stmt_add_finance_loyalty_card FROM @add_finance_loyalty_card`,
    `EXECUTE stmt_add_finance_loyalty_card`,
    `DEALLOCATE PREPARE stmt_add_finance_loyalty_card`,
  ],
};
