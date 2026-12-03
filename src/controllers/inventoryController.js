import { pool } from '../config/db.js';
import InventoryRepository from '../repositories/InventoryRepository.js';
import AuditRepository from '../repositories/AuditRepository.js';
import { notificationSystem } from '../utils/NotificationObserver.js';

/**
 * Obtener todos los productos con su stock y precios desglosados por sede
 */
export const getProductsWithStock = async (req, res) => {
  try {
    const products = await InventoryRepository.getProducts();
    const stocks = await InventoryRepository.getStocks();

    const result = products.map(prod => {
      const prodStocks = stocks.filter(s => s.producto_id === prod.id);
      
      const sedeStockMap = {};
      let totalStock = 0;
      let defaultPrice = 0;

      prodStocks.forEach(s => {
        const qty = parseFloat(s.stock_actual) || 0;
        totalStock += qty;
        sedeStockMap[s.sede_id] = {
          sede_id: s.sede_id,
          sede_nombre: s.sede_nombre,
          stock_actual: qty,
          stock_minimo: parseFloat(s.stock_minimo) || 0,
          precio_venta: parseFloat(s.precio_venta) || 0,
          disponible: s.disponible_en_sede
        };
        if (!defaultPrice && s.precio_venta > 0) {
          defaultPrice = parseFloat(s.precio_venta);
        }
      });

      return {
        ...prod,
        precio_referencia: defaultPrice,
        total_stock: totalStock,
        sedes: sedeStockMap
      };
    });

    return res.status(200).json({ success: true, products: result });
  } catch (error) {
    console.error('[Inventory Error] getProductsWithStock:', error);
    return res.status(500).json({ success: false, message: 'Error al consultar productos e inventario: ' + error.message });
  }
};

export const getCategories = async (req, res) => {
  try {
    const categories = await InventoryRepository.getCategories();
    return res.status(200).json({ success: true, categories });
  } catch (error) {
    console.error('[Inventory Error] getCategories:', error);
    return res.status(500).json({ success: false, message: 'Error al consultar categorías: ' + error.message });
  }
};

export const createCategory = async (req, res) => {
  try {
    const { nombre, descripcion, imagen_url } = req.body;
    if (!nombre || !nombre.trim()) return res.status(400).json({ success: false, message: 'Nombre de categoría requerido.' });
    
    const newCategory = await InventoryRepository.createCategory(nombre.trim(), descripcion ? descripcion.trim() : null, imagen_url || null);
    if (req.user) {
      await AuditRepository.logAction(
        req.user.id,
        req.user.username,
        'CREAR_CATEGORIA',
        `Creó la categoría "${newCategory.nombre}" (ID: ${newCategory.id})${imagen_url ? ` con imagen de perfil (${imagen_url})` : ''}`,
        req.ip
      );
    }
    return res.status(201).json({ success: true, message: 'Categoría creada exitosamente.', category: newCategory });
  } catch (error) {
    console.error('[Inventory Error] createCategory:', error);
    return res.status(500).json({ success: false, message: 'Error al crear categoría: ' + error.message });
  }
};

export const updateCategory = async (req, res) => {
  try {
    const categoryId = Number(req.params.id);
    if (!categoryId) {
      return res.status(400).json({ success: false, message: 'ID de categoría inválido.' });
    }

    const existing = await InventoryRepository.findCategoryById(categoryId);
    if (!existing) {
      return res.status(404).json({ success: false, message: 'Categoría no encontrada.' });
    }

    const { nombre, descripcion, imagen_url } = req.body;
    const finalImageUrl = imagen_url === undefined ? existing.imagen_url : (imagen_url || null);

    const updated = await InventoryRepository.updateCategory(categoryId, {
      nombre: nombre ? nombre.trim() : existing.nombre,
      descripcion: descripcion !== undefined ? descripcion : existing.descripcion,
      imagen_url: finalImageUrl
    });

    if (req.user) {
      await AuditRepository.logAction(
        req.user.id,
        req.user.username,
        'ACTUALIZAR_CATEGORIA',
        `Actualizó la categoría "${updated.nombre}" (ID: ${categoryId})${finalImageUrl ? ` — Imagen de perfil: ${finalImageUrl}` : ' — Con ícono de respaldo'}`,
        req.ip
      );
    }

    return res.status(200).json({
      success: true,
      message: 'Categoría actualizada exitosamente.',
      category: updated
    });
  } catch (error) {
    console.error('[Inventory Error] updateCategory:', error);
    return res.status(500).json({ success: false, message: 'Error al actualizar categoría: ' + error.message });
  }
};

export const deleteCategory = async (req, res) => {
  try {
    const categoryId = Number(req.params.id);
    if (!categoryId) {
      return res.status(400).json({ success: false, message: 'ID de categoría inválido.' });
    }

    const result = await InventoryRepository.deleteCategoryAndReassignProducts(categoryId);
    if (result.notFound) {
      return res.status(404).json({ success: false, message: 'Categoría no encontrada.' });
    }
    if (result.isProtected) {
      return res.status(400).json({
        success: false,
        message: `La categoría "${result.categoryName}" es la categoría contenedora de respaldo del sistema y no puede eliminarse (pero sí puedes editar su nombre e imagen).`
      });
    }

    if (req.user) {
      await AuditRepository.logAction(
        req.user.id,
        req.user.username,
        'ELIMINAR_CATEGORIA',
        `Eliminó la categoría "${result.deleted.nombre}" (ID: ${categoryId}) — ${result.movedProductsCount} producto(s) movidos a "${result.targetCategoryName}"`,
        req.ip
      );
    }

    return res.status(200).json({
      success: true,
      message: `Categoría "${result.deleted.nombre}" eliminada exitosamente. ${result.movedProductsCount} producto(s) fueron trasladados a "${result.targetCategoryName}".`,
      movedProductsCount: result.movedProductsCount,
      targetCategoryId: result.targetCategoryId,
      targetCategoryName: result.targetCategoryName
    });
  } catch (error) {
    console.error('[Inventory Error] deleteCategory:', error);
    return res.status(500).json({ success: false, message: 'Error al eliminar categoría: ' + error.message });
  }
};

/**
 * Crear producto transaccional (PostgreSQL)
 */
export const createProduct = async (req, res) => {
  const client = await pool.connect();
  try {
    const { codigo_sku, nombre, descripcion, categoria_id, unidad_medida, sedesData, imagen_url, marca } = req.body;
    if (!codigo_sku || !nombre) return res.status(400).json({ success: false, message: 'SKU y nombre requeridos.' });

    const cleanSku = codigo_sku.trim().toUpperCase();
    const existing = await InventoryRepository.checkSkuExists(cleanSku);
    if (existing.length > 0) return res.status(409).json({ success: false, message: 'El SKU ya existe.' });

    await client.query('BEGIN');

    const prodResult = await client.query(
      `INSERT INTO productos (codigo_sku, nombre, descripcion, categoria_id, unidad_medida, marca, imagen_url, activo)
       VALUES ($1, $2, $3, $4, $5, $6, $7, TRUE) RETURNING id`,
      [cleanSku, nombre.trim(), descripcion ? descripcion.trim() : null, categoria_id || null, unidad_medida || 'UNIDAD', marca ? marca.trim() : null, imagen_url || null]
    );
    const productId = prodResult.rows[0].id;

    const allSedes = await InventoryRepository.getActiveSedes();

    for (const sede of allSedes) {
      const dataForSede = (sedesData && Array.isArray(sedesData)) 
        ? sedesData.find(s => Number(s.sede_id) === Number(sede.id)) : null;

      const stockActual = dataForSede ? parseFloat(dataForSede.stock_actual) || 0 : 0;
      const stockMinimo = dataForSede && dataForSede.stock_minimo !== undefined ? parseFloat(dataForSede.stock_minimo) || 0 : 5;
      const precioVenta = dataForSede ? parseFloat(dataForSede.precio_venta) || 0 : 0;
      const disponibleEnSede = dataForSede && dataForSede.disponible_en_sede !== undefined ? Boolean(dataForSede.disponible_en_sede) : true;

      await client.query(
        `INSERT INTO producto_sede (producto_id, sede_id, stock_actual, stock_minimo, precio_venta, disponible_en_sede)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [productId, sede.id, stockActual, stockMinimo, precioVenta, disponibleEnSede]
      );

      if (stockActual > 0) {
        await client.query(
          `INSERT INTO movimientos_inventario (tipo_movimiento, producto_id, sede_id, usuario_id, cantidad, stock_anterior, stock_posterior, precio_unitario, referencia_documento, motivo_observacion)
           VALUES ('ENTRADA', $1, $2, $3, $4, 0.00, $5, $6, 'ALTA-INICIAL', 'Carga inicial al crear producto')`,
          [productId, sede.id, req.user ? req.user.id : 1, stockActual, stockActual, precioVenta]
        );
      }
    }

    await client.query('COMMIT');
    if (req.user) {
      await AuditRepository.logAction(req.user.id, req.user.username, 'CREAR_PRODUCTO', `Creó el producto ${cleanSku} - ${nombre}`, req.ip);
    }
    if (req.app.get('io')) {
      req.app.get('io').emit('stock_actualizado', { type: 'PRODUCTO_CREADO', productId });
    }
    return res.status(201).json({ success: true, message: 'Producto creado exitosamente.', productId });

  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[Create Product Error]:', error);
    return res.status(500).json({ success: false, message: 'Error interno: ' + error.message });
  } finally {
    client.release();
  }
};

/**
 * Traslado transaccional
 */
export const executeTransfer = async (req, res) => {
  const client = await pool.connect();
  try {
    const { producto_id, sede_origen_id, sede_destino_id, cantidad, observaciones } = req.body;
    if (!producto_id || !sede_origen_id || !sede_destino_id || !cantidad) return res.status(400).json({ success: false, message: 'Datos incompletos.' });

    const qty = parseFloat(cantidad);
    if (sede_origen_id === sede_destino_id || qty <= 0) return res.status(400).json({ success: false, message: 'Sedes iguales o cantidad inválida.' });

    if (req.user && req.user.rol === 'ENCARGADO') {
      if (Number(sede_origen_id) !== req.user.sede_id) {
        return res.status(403).json({ success: false, message: 'Restricción de rol: Solo puedes enviar mercancía desde tu sede asignada.' });
      }
    }

    await client.query('BEGIN');

    const origRows = await client.query(
      `SELECT stock_actual, precio_venta FROM producto_sede 
       WHERE producto_id = $1 AND sede_id = $2 FOR UPDATE`,
      [producto_id, sede_origen_id]
    );

    if (origRows.rows.length === 0) throw new Error('Producto no existe en origen');
    const origStock = parseFloat(origRows.rows[0].stock_actual);
    if (origStock < qty) throw new Error('Stock insuficiente');

    const destRows = await client.query(
      `SELECT stock_actual, precio_venta FROM producto_sede 
       WHERE producto_id = $1 AND sede_id = $2 FOR UPDATE`,
      [producto_id, sede_destino_id]
    );

    let destStock = 0;
    let precioDestino = origRows.rows[0].precio_venta;

    if (destRows.rows.length === 0) {
      await client.query(
        `INSERT INTO producto_sede (producto_id, sede_id, stock_actual, stock_minimo, precio_venta, disponible_en_sede)
         VALUES ($1, $2, 0.00, 5.00, $3, TRUE)`,
        [producto_id, sede_destino_id, precioDestino]
      );
    } else {
      destStock = parseFloat(destRows.rows[0].stock_actual);
      precioDestino = destRows.rows[0].precio_venta;
    }

    const newOrigStock = origStock - qty;
    const newDestStock = destStock + qty;

    await client.query(`UPDATE producto_sede SET stock_actual = $1 WHERE producto_id = $2 AND sede_id = $3`, [newOrigStock, producto_id, sede_origen_id]);
    await client.query(`UPDATE producto_sede SET stock_actual = $1 WHERE producto_id = $2 AND sede_id = $3`, [newDestStock, producto_id, sede_destino_id]);

    const trasladoRes = await client.query(
      `INSERT INTO traslados (producto_id, sede_origen_id, sede_destino_id, cantidad, precio_destino_vigente, usuario_envia_id, estado, observaciones, fecha_recepcion)
       VALUES ($1, $2, $3, $4, $5, $6, 'COMPLETADO', $7, NOW()) RETURNING id`,
      [producto_id, sede_origen_id, sede_destino_id, qty, precioDestino, req.user ? req.user.id : 1, observaciones || 'Traslado']
    );
    const trasladoId = trasladoRes.rows[0].id;

    await client.query(
      `INSERT INTO movimientos_inventario (tipo_movimiento, producto_id, sede_id, usuario_id, cantidad, stock_anterior, stock_posterior, precio_unitario, traslado_id, referencia_documento, motivo_observacion)
       VALUES ('TRASLADO_SALIDA', $1, $2, $3, $4, $5, $6, $7, $8, $9, 'Salida por traslado')`,
      [producto_id, sede_origen_id, req.user ? req.user.id : 1, qty, origStock, newOrigStock, origRows.rows[0].precio_venta, trasladoId, 'TR-' + trasladoId]
    );

    await client.query(
      `INSERT INTO movimientos_inventario (tipo_movimiento, producto_id, sede_id, usuario_id, cantidad, stock_anterior, stock_posterior, precio_unitario, traslado_id, referencia_documento, motivo_observacion)
       VALUES ('TRASLADO_ENTRADA', $1, $2, $3, $4, $5, $6, $7, $8, $9, 'Entrada por traslado')`,
      [producto_id, sede_destino_id, req.user ? req.user.id : 1, qty, destStock, newDestStock, precioDestino, trasladoId, 'TR-' + trasladoId]
    );

    await client.query('COMMIT');
    
    if (req.user) {
      await AuditRepository.logAction(req.user.id, req.user.username, 'TRASLADO', `Trasladó ${qty} un. de SKU-${producto_id} de Sede ${sede_origen_id} a Sede ${sede_destino_id}`, req.ip);
    }

    // Notificar a todos los encargados y administradores usando Socket.IO
    if (req.app.get('io')) {
      const io = req.app.get('io');
      io.emit('traslado_nuevo', { cantidad: qty, producto: 'SKU-' + producto_id });
      io.emit('stock_actualizado', { from: sede_origen_id, to: sede_destino_id });
    }
    
    notificationSystem.notifyAll({
      type: 'NUEVO_TRASLADO',
      message: `Nuevo traslado ejecutado. ${qty} unidades movidas.`,
      sede_origen_id,
      sede_destino_id
    });
    
    return res.status(200).json({ success: true, message: 'Traslado completado.' });

  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[Transfer Error]:', error);
    return res.status(500).json({ success: false, message: 'Error: ' + error.message });
  } finally {
    client.release();
  }
};

export const getRecentTransfers = async (req, res) => {
  try {
    const transfers = await InventoryRepository.getRecentTransfers();
    return res.status(200).json({ success: true, transfers });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Error al consultar traslados.' });
  }
};

export const updateProduct = async (req, res) => {
  const client = await pool.connect();
  try {
    const productId = req.params.id;
    const { codigo_sku, nombre, descripcion, unidad_medida, sedesData, imagen_url, categoria_id, marca } = req.body;
    
    if (!codigo_sku || !nombre) return res.status(400).json({ success: false, message: 'SKU y nombre requeridos.' });

    await client.query('BEGIN');

    // 1. Actualizar datos principales del producto (incluyendo categoria_id y marca)
    await client.query(
      `UPDATE productos 
       SET codigo_sku = $1, nombre = $2, descripcion = $3, unidad_medida = $4, imagen_url = $5,
           categoria_id = $6, marca = $7
       WHERE id = $8`,
      [
        codigo_sku.trim().toUpperCase(), 
        nombre.trim(), 
        descripcion ? descripcion.trim() : null, 
        unidad_medida || 'UNIDAD', 
        imagen_url || null, 
        categoria_id ? Number(categoria_id) : null,
        marca ? marca.trim() : null,
        productId
      ]
    );

    // 2. Actualizar stock y precio por cada sede
    if (sedesData && Array.isArray(sedesData)) {
      for (const s of sedesData) {
        const stockActual = parseFloat(s.stock_actual) || 0;
        const precioVenta = parseFloat(s.precio_venta) || 0;
        const hasDisponible = s.disponible_en_sede !== undefined;
        const disponibleEnSede = hasDisponible ? Boolean(s.disponible_en_sede) : true;
        const hasStockMinimo = s.stock_minimo !== undefined;
        const stockMinimo = hasStockMinimo ? (parseFloat(s.stock_minimo) || 0) : 5;

        const existingSede = await client.query(
          `SELECT stock_actual, precio_venta, disponible_en_sede, stock_minimo FROM producto_sede WHERE producto_id = $1 AND sede_id = $2 FOR UPDATE`,
          [productId, s.sede_id]
        );

        if (existingSede.rows.length > 0) {
          const oldStock = parseFloat(existingSede.rows[0].stock_actual);
          const finalDisponible = hasDisponible ? disponibleEnSede : existingSede.rows[0].disponible_en_sede;
          const finalStockMinimo = hasStockMinimo ? stockMinimo : parseFloat(existingSede.rows[0].stock_minimo) || 0;

          await client.query(
            `UPDATE producto_sede 
             SET stock_actual = $1, precio_venta = $2, disponible_en_sede = $3, stock_minimo = $4
             WHERE producto_id = $5 AND sede_id = $6`,
            [stockActual, precioVenta, finalDisponible, finalStockMinimo, productId, s.sede_id]
          );

          if (oldStock !== stockActual) {
            const diff = stockActual - oldStock;
            const tipoMov = diff > 0 ? 'ENTRADA' : 'SALIDA';
            await client.query(
              `INSERT INTO movimientos_inventario (tipo_movimiento, producto_id, sede_id, usuario_id, cantidad, stock_anterior, stock_posterior, precio_unitario, referencia_documento, motivo_observacion)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'AJUSTE-MANUAL', 'Ajuste manual desde edición de producto')`,
              [tipoMov, productId, s.sede_id, req.user ? req.user.id : 1, Math.abs(diff), oldStock, stockActual, precioVenta]
            );
          }
        } else {
          await client.query(
            `INSERT INTO producto_sede (producto_id, sede_id, stock_actual, stock_minimo, precio_venta, disponible_en_sede)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [productId, s.sede_id, stockActual, stockMinimo, precioVenta, disponibleEnSede]
          );

          if (stockActual > 0) {
             await client.query(
              `INSERT INTO movimientos_inventario (tipo_movimiento, producto_id, sede_id, usuario_id, cantidad, stock_anterior, stock_posterior, precio_unitario, referencia_documento, motivo_observacion)
               VALUES ('ENTRADA', $1, $2, $3, $4, 0.00, $5, $6, 'ALTA-EDICION', 'Stock inicial al editar')`,
              [productId, s.sede_id, req.user ? req.user.id : 1, stockActual, stockActual, precioVenta]
            );
          }
        }
      }
    }

    await client.query('COMMIT');
    
    if (req.user) {
      await AuditRepository.logAction(req.user.id, req.user.username, 'EDITAR_PRODUCTO', `Editó el producto ID ${productId} - ${nombre}`, req.ip);
    }

    // Notificar actualización general de inventario
    if (req.app.get('io')) {
      const io = req.app.get('io');
      io.emit('stock_actualizado', { type: 'PRODUCTO_EDITADO', message: `El producto ${nombre} ha sido actualizado.` });
    }

    return res.status(200).json({ success: true, message: 'Producto actualizado exitosamente.' });
  } catch (error) {
    await client.query('ROLLBACK');
    console.error('[Update Product Error]:', error);
    return res.status(500).json({ success: false, message: 'Error interno: ' + error.message });
  } finally {
    client.release();
  }
};

export const deleteProduct = async (req, res) => {
  try {
    const success = await InventoryRepository.deactivateProduct(req.params.id);
    if (!success) return res.status(404).json({ success: false, message: 'Producto no encontrado.' });
    if (req.user) {
      await AuditRepository.logAction(req.user.id, req.user.username, 'ELIMINAR_PRODUCTO', `Desactivó el producto ID ${req.params.id}`, req.ip);
    }
    if (req.app.get('io')) {
      req.app.get('io').emit('stock_actualizado', { type: 'PRODUCTO_ELIMINADO', productId: req.params.id });
    }
    return res.status(200).json({ success: true, message: 'Producto desactivado.' });
  } catch (error) {
    return res.status(500).json({ success: false, message: 'Error al desactivar el producto.' });
  }
};
