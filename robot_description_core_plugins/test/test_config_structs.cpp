// Copyright (c) 2026 Shahwaz Khan
// SPDX-License-Identifier: BSD-3-Clause
//
// Unit tests for the plain-data configuration structures defined in
// robot_config_manager.hpp (RobotConfig, RobotSpecifications, RobotFilter,
// CategoryInfo, ConfigSource).
//
// These structures carry the validation/emptiness contracts that the rest of
// the plugin relies on. They are pure C++ value types with no MoveIt (or any
// ROS) coupling, so these tests remain valid regardless of whether MoveIt is
// part of the build.

#include <gtest/gtest.h>

#include "robot_description_core_plugins/robot_config_manager.hpp"

using robot_description::core_plugins::CategoryInfo;
using robot_description::core_plugins::ConfigSource;
using robot_description::core_plugins::RobotConfig;
using robot_description::core_plugins::RobotFilter;
using robot_description::core_plugins::RobotSpecifications;

// ---------------------------------------------------------------------------
// RobotConfig::isValid()
// ---------------------------------------------------------------------------
TEST(RobotConfigStruct, IsValidRequiresIdNameAndPackage)
{
  RobotConfig cfg;
  EXPECT_FALSE(cfg.isValid()) << "default-constructed config must be invalid";

  cfg.id = "ur5";
  EXPECT_FALSE(cfg.isValid()) << "id alone is not enough";

  cfg.display_name = "UR5";
  EXPECT_FALSE(cfg.isValid()) << "id + name without urdf_package is invalid";

  cfg.urdf_package = "ur_description";
  EXPECT_TRUE(cfg.isValid()) << "id + name + urdf_package is valid";
}

TEST(RobotConfigStruct, IsValidRejectsEmptyFields)
{
  RobotConfig cfg;
  cfg.id = "ur5";
  cfg.display_name = "UR5";
  cfg.urdf_package = "ur_description";
  ASSERT_TRUE(cfg.isValid());

  // Clearing any one required field must invalidate it.
  RobotConfig missing_id = cfg;
  missing_id.id.clear();
  EXPECT_FALSE(missing_id.isValid());

  RobotConfig missing_name = cfg;
  missing_name.display_name.clear();
  EXPECT_FALSE(missing_name.isValid());

  RobotConfig missing_pkg = cfg;
  missing_pkg.urdf_package.clear();
  EXPECT_FALSE(missing_pkg.isValid());
}

// ---------------------------------------------------------------------------
// RobotSpecifications::isValid()
// ---------------------------------------------------------------------------
TEST(RobotSpecificationsStruct, IsValidRequiresPositiveCoreSpecs)
{
  RobotSpecifications specs;  // all-zero defaults
  EXPECT_FALSE(specs.isValid());

  specs.degrees_of_freedom = 6;
  EXPECT_FALSE(specs.isValid()) << "dof alone is insufficient";

  specs.payload_kg = 5.0;
  EXPECT_FALSE(specs.isValid()) << "dof + payload still needs reach";

  specs.reach_mm = 850.0;
  EXPECT_TRUE(specs.isValid()) << "dof + payload + reach all positive";
}

TEST(RobotSpecificationsStruct, IsValidRejectsZeroOrNegative)
{
  RobotSpecifications specs;
  specs.degrees_of_freedom = 6;
  specs.payload_kg = 5.0;
  specs.reach_mm = 850.0;
  ASSERT_TRUE(specs.isValid());

  specs.degrees_of_freedom = 0;
  EXPECT_FALSE(specs.isValid());
  specs.degrees_of_freedom = 6;

  specs.payload_kg = 0.0;
  EXPECT_FALSE(specs.isValid());
  specs.payload_kg = 5.0;

  specs.reach_mm = -1.0;
  EXPECT_FALSE(specs.isValid());
}

TEST(RobotSpecificationsStruct, DefaultsAreZeroedAndFlagsFalse)
{
  RobotSpecifications specs;
  EXPECT_EQ(specs.degrees_of_freedom, 0);
  EXPECT_DOUBLE_EQ(specs.payload_kg, 0.0);
  EXPECT_DOUBLE_EQ(specs.reach_mm, 0.0);
  EXPECT_FALSE(specs.safety_certified);
  EXPECT_FALSE(specs.collaborative);
  EXPECT_FALSE(specs.torque_sensing);
  EXPECT_TRUE(specs.mounting_options.empty());
}

// ---------------------------------------------------------------------------
// RobotFilter::isEmpty()
// ---------------------------------------------------------------------------
TEST(RobotFilterStruct, DefaultIsEmpty)
{
  RobotFilter filter;
  EXPECT_TRUE(filter.isEmpty());
}

TEST(RobotFilterStruct, AnyConstraintMakesItNonEmpty)
{
  {
    RobotFilter f;
    f.category = "arm";
    EXPECT_FALSE(f.isEmpty());
  }
  {
    RobotFilter f;
    f.min_payload = 1.0;
    EXPECT_FALSE(f.isEmpty());
  }
  {
    RobotFilter f;
    f.max_reach = 1000.0;
    EXPECT_FALSE(f.isEmpty());
  }
  {
    RobotFilter f;
    f.degrees_of_freedom = 7;
    EXPECT_FALSE(f.isEmpty());
  }
  {
    RobotFilter f;
    f.collaborative_only = true;
    EXPECT_FALSE(f.isEmpty());
  }
  {
    RobotFilter f;
    f.required_tags.push_back("welding");
    EXPECT_FALSE(f.isEmpty());
  }
  {
    RobotFilter f;
    f.search_text = "ur";
    EXPECT_FALSE(f.isEmpty());
  }
}

// ---------------------------------------------------------------------------
// CategoryInfo
// ---------------------------------------------------------------------------
TEST(CategoryInfoStruct, ConstructorPopulatesFields)
{
  CategoryInfo info("arm", "Robot Arm", "Articulated arm", "Acme", "acme.test");
  EXPECT_EQ(info.id, "arm");
  EXPECT_EQ(info.display_name, "Robot Arm");
  EXPECT_EQ(info.description, "Articulated arm");
  EXPECT_EQ(info.manufacturer, "Acme");
  EXPECT_EQ(info.website, "acme.test");
}

TEST(CategoryInfoStruct, OptionalFieldsDefaultEmpty)
{
  CategoryInfo info("arm", "Robot Arm");
  EXPECT_EQ(info.description, "");
  EXPECT_EQ(info.manufacturer, "");
  EXPECT_EQ(info.website, "");
}

// ---------------------------------------------------------------------------
// ConfigSource
// ---------------------------------------------------------------------------
TEST(ConfigSourceStruct, StoresPathAndDescription)
{
  ConfigSource src("/tmp/robots.yaml", "unit test");
  EXPECT_EQ(src.file_path, std::filesystem::path("/tmp/robots.yaml"));
  EXPECT_EQ(src.description, "unit test");
  // load_time is stamped at construction; just confirm it is set to a sane
  // (non-default) value by comparing against the epoch.
  EXPECT_GT(src.load_time.time_since_epoch().count(), 0);
}

int main(int argc, char** argv)
{
  ::testing::InitGoogleTest(&argc, argv);
  return RUN_ALL_TESTS();
}
