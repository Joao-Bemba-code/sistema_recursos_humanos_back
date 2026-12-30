var { Op } = require("sequelize");
var { Perfil } = require("../models");
var { perfisUtilizador, fundirPermissoes } = require("../protect/rbac");

// Nivel efetivo de um utilizador (maximo entre o perfil principal e os extras).
// O super-admin da plataforma nao tem nivel de organizacao, mas pode atribuir
// qualquer perfil.
var nivelEfetivo = function (utilizador) {
  if (!utilizador) return 0;
  if (utilizador.super_admin) return Infinity;
  try {
    return Number(fundirPermissoes(perfisUtilizador(utilizador)).nivel) || 0;
  } catch (e) {
    return 0;
  }
};

// Valida que todos os perfis existem e que quem faz o pedido pode atribui-los.
// Um utilizador de organizacao nunca pode atribuir um perfil de nivel superior
// ao seu (impede que um gestor de RH crie ou promova outra conta a
// Administrador Geral). Devolve { perfis } ou { erro, status }.
var validarPerfis = async function (utilizadorSessao, ids, transaction) {
  var unicos = [];
  (ids || []).forEach(function (id) {
    var s = String(id === null || id === undefined ? "" : id).trim();
    if (s && unicos.indexOf(s) === -1) unicos.push(s);
  });
  if (unicos.length === 0) return { perfis: [] };

  var opcoes = { where: { id: { [Op.in]: unicos } } };
  if (transaction) opcoes.transaction = transaction;
  var encontrados = await Perfil.findAll(opcoes);
  var porId = {};
  (encontrados || []).forEach(function (p) { porId[String(p.id)] = p; });

  var perfis = [];
  for (var i = 0; i < unicos.length; i++) {
    var perfil = porId[unicos[i]];
    if (!perfil) {
      return { erro: "Perfil não encontrado.", status: 400 };
    }
    perfis.push(perfil);
  }

  if (!(utilizadorSessao && utilizadorSessao.super_admin)) {
    var nivelSessao = nivelEfetivo(utilizadorSessao);
    for (var j = 0; j < perfis.length; j++) {
      if ((Number(perfis[j].nivel) || 0) > nivelSessao) {
        return { erro: "Não pode atribuir um perfil de nível superior ao seu.", status: 403 };
      }
    }
  }

  return { perfis: perfis };
};

// Perfis de administracao da organizacao. Estas contas sao obrigadas a ter
// verificacao em dois passos (2FA) activa.
var ROLES_ADMIN = ["Administrador Geral"];

// Verdadeiro para o super-admin da plataforma e para administradores gerais
// de uma organizacao (perfil principal ou adicional, activo).
var ehAdministrador = function (utilizador) {
  if (!utilizador) return false;
  if (utilizador.super_admin) return true;
  try {
    return perfisUtilizador(utilizador).some(function (p) {
      return p && p.activo !== false && ROLES_ADMIN.indexOf(p.nome) !== -1;
    });
  } catch (e) {
    return false;
  }
};

// Contas que tem de manter o 2FA activo (nao podem desactivar).
var exigir2fa = function (utilizador) {
  return ehAdministrador(utilizador);
};

module.exports = { nivelEfetivo, validarPerfis, ehAdministrador, exigir2fa };
