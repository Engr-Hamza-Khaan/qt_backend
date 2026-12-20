const { DataTypes } = require('../orm');
const sequelize = require('../config/db.config');

const VendorProfile = sequelize.define('VendorProfile', {
  id: {
    type: DataTypes.UUID,
    defaultValue: DataTypes.UUIDV4,
    primaryKey: true
  },
  userId: {
    type: DataTypes.UUID,
    allowNull: false,
    unique: true
  },
  companyName: {
    type: DataTypes.STRING,
    allowNull: false
  },
  contactPerson: {
    type: DataTypes.STRING,
    allowNull: true
  },
  email: {
    type: DataTypes.STRING,
    allowNull: false,
    validate: {
      isEmail: true
    }
  },
  phone: {
    type: DataTypes.STRING,
    allowNull: true
  },
  address: {
    type: DataTypes.TEXT,
    allowNull: true
  },
  balance: {
    type: DataTypes.DECIMAL(12, 2),
    defaultValue: 0.00,
    allowNull: false,
    comment: 'Current balance owed to the vendor for sales'
  },
  pendingPayments: {
    type: DataTypes.DECIMAL(12, 2),
    defaultValue: 0.00,
    allowNull: false,
    comment: 'Payments scheduled/pending'
  },
  paidPayments: {
    type: DataTypes.DECIMAL(12, 2),
    defaultValue: 0.00,
    allowNull: false,
    comment: 'Total payments paid to date'
  },
  status: {
    type: DataTypes.ENUM('Active', 'Suspended', 'Pending Approval'),
    defaultValue: 'Pending Approval'
  },
  maxActiveAds: {
    type: DataTypes.INTEGER,
    allowNull: false,
    defaultValue: 3,
    validate: {
      min: 1,
      max: 5
    },
    comment: 'Maximum number of live Used Console Ads allowed for this vendor (1 to 5)'
  },
  allowedFeatures: {
    type: DataTypes.JSONB,
    allowNull: true,
    defaultValue: {
      usedConsoleAds: true,
      stockManagement: true,
      payoutRequests: true,
      orderHistory: true,
      productCatalog: true,
      analytics: true
    },
    comment: 'Feature access permissions controlled by Super Admin'
  }
});

module.exports = VendorProfile;
