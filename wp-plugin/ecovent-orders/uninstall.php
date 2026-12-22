<?php
// Видалення плагіна: прибрати його налаштування (замовлення не зачіпаються).
if ( ! defined( 'WP_UNINSTALL_PLUGIN' ) ) {
	exit;
}
delete_option( 'ecovent_orders_key' );
delete_option( 'ecovent_orders_seen' );
delete_option( 'ecovent_orders_pay_hint' );
