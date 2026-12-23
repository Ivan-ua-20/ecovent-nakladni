<?php
/**
 * Plugin Name: Ековент: замовлення на портал
 * Description: Передає замовлення WooCommerce на внутрішній портал «Ековент накладні» (розділ «Маркетплейси → Сайт iHunt»). На сайті нічого не змінює, лише віддає замовлення за секретним ключем.
 * Version: 1.0.1
 * Requires at least: 5.8
 * Requires PHP: 7.2
 * Author: Ековент
 * License: GPLv2 or later
 *
 * Як працює: портал раз на кілька хвилин сам забирає змінені замовлення з адреси
 * /?rest_route=/ecovent/v1/orders і передає ключ у заголовку X-Ecovent-Key. Без ключа сайт нічого не віддає.
 */

if ( ! defined( 'ABSPATH' ) ) {
	exit;
}

const ECOVENT_ORDERS_KEY  = 'ecovent_orders_key';
const ECOVENT_ORDERS_SEEN = 'ecovent_orders_seen';
const ECOVENT_ORDERS_HINT = 'ecovent_orders_pay_hint';

function ecovent_orders_key() {
	$key = (string) get_option( ECOVENT_ORDERS_KEY, '' );
	if ( strlen( $key ) < 32 ) {
		$key = wp_generate_password( 48, false, false );
		update_option( ECOVENT_ORDERS_KEY, $key, false );
	}
	return $key;
}
register_activation_hook( __FILE__, 'ecovent_orders_key' );

// ---------------------------------------------------------------- замовлення для порталу

add_action( 'rest_api_init', function () {
	register_rest_route( 'ecovent/v1', '/orders', array(
		'methods'             => 'GET',
		'callback'            => 'ecovent_orders_rest',
		'permission_callback' => 'ecovent_orders_allowed',
	) );
} );

function ecovent_orders_allowed( WP_REST_Request $request ) {
	$saved = (string) get_option( ECOVENT_ORDERS_KEY, '' );
	$given = (string) $request->get_header( 'x_ecovent_key' );
	if ( strlen( $saved ) < 32 || ! hash_equals( $saved, $given ) ) {
		return new WP_Error( 'ecovent_key', 'Невірний ключ.', array( 'status' => 401 ) );
	}
	return true;
}

function ecovent_orders_rest( WP_REST_Request $request ) {
	if ( ! function_exists( 'wc_get_orders' ) ) {
		return new WP_Error( 'ecovent_no_shop', 'WooCommerce вимкнено.', array( 'status' => 503 ) );
	}
	nocache_headers();
	// усі статуси, крім чернеток кошика; «trash» — щоб портал бачив видалені
	$statuses = array_diff( array_keys( wc_get_order_statuses() ), array( 'wc-checkout-draft' ) );
	$args     = array(
		'type'     => 'shop_order',
		'status'   => array_merge( array_values( $statuses ), array( 'trash' ) ),
		'paginate' => true,
		'orderby'  => 'ID',
	);
	$last = min( 20, absint( $request->get_param( 'last' ) ) );
	if ( $last ) {
		$args['limit'] = $last;
		$args['order'] = 'DESC';
	} else {
		$args['limit'] = max( 1, min( 100, absint( $request->get_param( 'per_page' ) ) ?: 50 ) );
		$args['paged'] = max( 1, absint( $request->get_param( 'page' ) ) );
		$args['order'] = 'ASC';
		$after         = absint( $request->get_param( 'modified_after' ) );
		if ( $after ) {
			$args['date_modified'] = '>=' . $after;
		}
	}
	$found  = wc_get_orders( $args );
	$orders = array();
	foreach ( $found->orders as $order ) {
		if ( $order instanceof WC_Order ) {
			$orders[] = ecovent_orders_row( $order );
		}
	}
	update_option( ECOVENT_ORDERS_SEEN, time(), false );
	return rest_ensure_response( array(
		'shop'    => wp_specialchars_decode( get_bloginfo( 'name' ), ENT_QUOTES ),
		'version' => '1.0.1',
		'pages'   => $last ? 1 : (int) $found->max_num_pages,
		'orders'  => $orders,
	) );
}

function ecovent_orders_date( $date ) {
	return $date ? gmdate( 'Y-m-d\TH:i:s\Z', $date->getTimestamp() ) : '';
}

function ecovent_orders_join( $parts, $glue ) {
	return implode( $glue, array_filter( array_map( 'trim', array_map( 'strval', $parts ) ), 'strlen' ) );
}

function ecovent_orders_row( WC_Order $order ) {
	$items = array();
	foreach ( $order->get_items() as $item ) {
		$product = $item->get_product();
		$photo   = $product && $product->get_image_id() ? wp_get_attachment_image_url( $product->get_image_id(), 'thumbnail' ) : '';
		$items[] = array(
			'id'    => $item->get_variation_id() ?: $item->get_product_id(),
			'name'  => wp_strip_all_tags( $item->get_name() ),
			'sku'   => $product ? (string) $product->get_sku() : '',
			'qty'   => (float) $item->get_quantity(),
			'total' => (float) $item->get_total() + (float) $item->get_total_tax(),
			'photo' => $photo ? $photo : '',
		);
	}
	$billing   = ecovent_orders_join( array( $order->get_billing_last_name(), $order->get_billing_first_name() ), ' ' );
	$shipping  = ecovent_orders_join( array( $order->get_shipping_last_name(), $order->get_shipping_first_name() ), ' ' );
	$ship_tel  = is_callable( array( $order, 'get_shipping_phone' ) ) ? (string) $order->get_shipping_phone() : '';
	$has_ship  = (bool) ecovent_orders_join( array( $order->get_shipping_city(), $order->get_shipping_address_1() ), '' );
	$address   = $has_ship
		? array( $order->get_shipping_city(), $order->get_shipping_address_1(), $order->get_shipping_address_2() )
		: array( $order->get_billing_city(), $order->get_billing_address_1(), $order->get_billing_address_2() );
	return array(
		'id'              => $order->get_id(),
		'number'          => (string) $order->get_order_number(),
		'created'         => ecovent_orders_date( $order->get_date_created() ),
		'modified'        => ecovent_orders_date( $order->get_date_modified() ),
		'status'          => $order->get_status(),
		'status_name'     => wc_get_order_status_name( $order->get_status() ),
		'customer'        => $billing ? $billing : $shipping,
		'phone'           => (string) $order->get_billing_phone(),
		'recipient'       => $shipping,
		'recipient_phone' => $ship_tel,
		'total'           => (float) $order->get_total(),
		'delivery'        => wp_strip_all_tags( $order->get_shipping_method() ),
		'address'         => ecovent_orders_join( $address, ', ' ),
		'pay_code'        => (string) $order->get_payment_method(),
		'pay_title'       => wp_strip_all_tags( $order->get_payment_method_title() ),
		'paid_at'         => ecovent_orders_date( $order->get_date_paid() ),
		'transaction_id'  => (string) $order->get_transaction_id(),
		'note'            => (string) $order->get_customer_note(),
		'url'             => $order->get_edit_order_url(),
		'items'           => $items,
	);
}

// ---------------------------------------------------------------- підказка покупцю (вимкнено, доки не ввімкнете)
// Для оплати на рахунок: просимо вказати номер замовлення в призначенні — за ним портал знаходить платіж.

// Оплата на рахунок: стандартний спосіб WooCommerce (bacs) або власний, упізнаний за назвою.
function ecovent_orders_is_transfer( $order ) {
	return 'bacs' === $order->get_payment_method()
		|| 1 === preg_match( '/реквізит|реквизит|рахунок|сч[её]т|переказ|перевод|на карт(ку|у)|iban/iu', (string) $order->get_payment_method_title() );
}

function ecovent_orders_hint_text( $order ) {
	if ( 'yes' !== get_option( ECOVENT_ORDERS_HINT, 'no' ) || ! $order instanceof WC_Order || ! ecovent_orders_is_transfer( $order ) ) {
		return '';
	}
	return sprintf( 'У призначенні платежу вкажіть, будь ласка: «Оплата замовлення %s». Так ми швидше побачимо вашу оплату.', $order->get_order_number() );
}

add_action( 'woocommerce_thankyou', function ( $order_id ) {
	$text = ecovent_orders_hint_text( wc_get_order( $order_id ) );
	if ( $text ) {
		echo '<p class="woocommerce-info">' . esc_html( $text ) . '</p>';
	}
}, 5 );

add_action( 'woocommerce_email_before_order_table', function ( $order, $sent_to_admin, $plain_text ) {
	$text = $sent_to_admin ? '' : ecovent_orders_hint_text( $order );
	if ( $text ) {
		echo $plain_text ? esc_html( $text ) . "\n\n" : '<p><strong>' . esc_html( $text ) . '</strong></p>';
	}
}, 5, 3 );

// ---------------------------------------------------------------- сторінка налаштувань: WooCommerce → Портал Ековент

add_action( 'admin_menu', function () {
	$parent = class_exists( 'WooCommerce' ) ? 'woocommerce' : 'options-general.php';
	add_submenu_page( $parent, 'Портал Ековент', 'Портал Ековент', 'manage_options', 'ecovent-orders', 'ecovent_orders_page' );
}, 99 );

add_filter( 'plugin_action_links_' . plugin_basename( __FILE__ ), function ( $links ) {
	array_unshift( $links, '<a href="' . esc_url( ecovent_orders_url() ) . '">Код підключення</a>' );
	return $links;
} );

function ecovent_orders_url( $args = array() ) {
	$base = class_exists( 'WooCommerce' ) ? 'admin.php' : 'options-general.php';
	return add_query_arg( array_merge( array( 'page' => 'ecovent-orders' ), $args ), admin_url( $base ) );
}

add_action( 'admin_post_ecovent_orders', function () {
	if ( ! current_user_can( 'manage_options' ) ) {
		wp_die( 'Немає доступу.' );
	}
	check_admin_referer( 'ecovent_orders' );
	if ( isset( $_POST['new_key'] ) ) {
		delete_option( ECOVENT_ORDERS_KEY );
		delete_option( ECOVENT_ORDERS_SEEN );
		ecovent_orders_key();
		$done = 'key';
	} else {
		update_option( ECOVENT_ORDERS_HINT, empty( $_POST['hint'] ) ? 'no' : 'yes', false );
		$done = 'saved';
	}
	wp_safe_redirect( ecovent_orders_url( array( 'done' => $done ) ) );
	exit;
} );

function ecovent_orders_page() {
	if ( ! current_user_can( 'manage_options' ) ) {
		return;
	}
	$code = untrailingslashit( set_url_scheme( home_url(), 'https' ) ) . '|' . ecovent_orders_key();
	$seen = (int) get_option( ECOVENT_ORDERS_SEEN, 0 );
	$done = isset( $_GET['done'] ) ? sanitize_key( wp_unslash( $_GET['done'] ) ) : '';
	?>
	<div class="wrap">
		<h1>Портал Ековент: замовлення сайту</h1>
		<?php if ( 'key' === $done ) : ?>
			<div class="notice notice-warning"><p>Створено новий код. Старий більше не працює — вставте новий код на порталі.</p></div>
		<?php elseif ( 'saved' === $done ) : ?>
			<div class="notice notice-success"><p>Збережено.</p></div>
		<?php endif; ?>
		<?php if ( ! class_exists( 'WooCommerce' ) ) : ?>
			<div class="notice notice-error"><p>WooCommerce вимкнено — замовлень немає звідки взяти.</p></div>
		<?php endif; ?>

		<h2>Код підключення</h2>
		<p>Скопіюйте цей код і вставте його на порталі: <strong>Налаштування → Доставка → Сайт iHunt (WordPress) → «+ Додати сайт»</strong>.</p>
		<p>
			<input type="text" id="ecovent-code" class="large-text code" style="max-width:760px" readonly value="<?php echo esc_attr( $code ); ?>" onclick="this.select()">
			<button type="button" class="button button-primary" id="ecovent-copy">Скопіювати код</button>
		</p>
		<p class="description">Код — як пароль: з ним видно замовлення й телефони покупців. Не надсилайте його в чати.</p>
		<p><strong>Зв'язок:</strong>
			<?php echo $seen ? esc_html( 'портал востаннє забирав замовлення ' . human_time_diff( $seen ) . ' тому' ) : 'портал ще не звертався до сайту'; ?>
		</p>

		<form method="post" action="<?php echo esc_url( admin_url( 'admin-post.php' ) ); ?>">
			<input type="hidden" name="action" value="ecovent_orders">
			<?php wp_nonce_field( 'ecovent_orders' ); ?>
			<h2>Щоб платежі знаходились самі</h2>
			<p><label><input type="checkbox" name="hint" value="1" <?php checked( get_option( ECOVENT_ORDERS_HINT, 'no' ), 'yes' ); ?>>
				Покупцям, які обрали оплату на рахунок, показувати після замовлення і в листі: «У призначенні платежу вкажіть: Оплата замовлення №…»</label></p>
			<p><button class="button button-primary">Зберегти</button></p>
			<h2>Новий код</h2>
			<p>Якщо код потрапив до сторонніх — створіть новий. Старий одразу перестане працювати.</p>
			<p><button class="button" name="new_key" value="1" onclick="return confirm('Створити новий код? Портал не отримуватиме замовлень, доки не вставите новий код там.')">Створити новий код</button></p>
		</form>
		<script>
		document.getElementById('ecovent-copy').addEventListener('click', function () {
			var f = document.getElementById('ecovent-code'), b = this;
			f.select();
			var ok = function () { b.textContent = 'Скопійовано'; };
			if (navigator.clipboard) { navigator.clipboard.writeText(f.value).then(ok, function () { document.execCommand('copy'); ok(); }); }
			else { document.execCommand('copy'); ok(); }
		});
		</script>
	</div>
	<?php
}
